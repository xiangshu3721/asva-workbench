-- ASVA P0 AI budget guard: request-scoped idempotency and safe leases.
-- This migration is forward-only. It never resets daily usage or releases an
-- active token until the reservation is terminal or its lease has expired.

BEGIN;

ALTER TABLE public.asva_ai_budget_v1
  DROP CONSTRAINT IF EXISTS asva_ai_budget_v1_active_check;

ALTER TABLE public.asva_ai_budget_v1
  ADD CONSTRAINT asva_ai_budget_v1_active_check CHECK (active >= 0 AND active <= 3);

ALTER TABLE public.asva_ai_budget_v1
  ADD COLUMN IF NOT EXISTS request_id text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS reclaimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS uncertain_result boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS active_reservation_ids text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS input_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS output_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS estimated_cost_usd numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attempted_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

-- Legacy V2 could mark an unknown model outcome FAILED while deliberately
-- retaining its active token. Such rows cannot be distinguished safely from
-- released failures after the fact. Refuse migration rather than silently
-- losing a live token or releasing the wrong reservation.
DO $legacy_budget_preflight$
DECLARE
  control_active bigint;
  active_reservations bigint;
BEGIN
  SELECT active INTO control_active
  FROM public.asva_ai_budget_v1
  WHERE id = 'control' AND kind = 'CONTROL';

  IF control_active IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = 'AI_BUDGET_CONTROL_MISSING: cannot reconcile legacy active reservations';
  END IF;

  SELECT count(*) INTO active_reservations
  FROM public.asva_ai_budget_v1
  WHERE kind = 'RESERVATION' AND status IN ('RESERVED', 'ATTEMPTED');

  IF control_active <> active_reservations THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = format(
        'AI_BUDGET_LEGACY_ACTIVE_MISMATCH: control.active=%s but RESERVED/ATTEMPTED reservations=%s; reconcile legacy FAILED reservations before applying this migration',
        control_active, active_reservations
      );
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.asva_ai_budget_v1 AS day_row
    WHERE day_row.kind = 'DAY'
      AND day_row.active <> (
        SELECT count(*)
        FROM public.asva_ai_budget_v1 AS reservation
        WHERE reservation.kind = 'RESERVATION'
          AND reservation.status IN ('RESERVED', 'ATTEMPTED')
          AND reservation.day = day_row.day
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.asva_ai_budget_v1 AS reservation
    WHERE reservation.kind = 'RESERVATION'
      AND reservation.status IN ('RESERVED', 'ATTEMPTED')
      AND NOT EXISTS (
        SELECT 1
        FROM public.asva_ai_budget_v1 AS day_row
        WHERE day_row.kind = 'DAY'
          AND day_row.day = reservation.day
      )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = 'AI_BUDGET_LEGACY_DAY_ACTIVE_MISMATCH: reconcile legacy daily active counters before applying this migration';
  END IF;
END
$legacy_budget_preflight$;

-- Legacy active records receive a bounded lease based on their last durable
-- update. This is not a quota reset and does not change used or active counts.
UPDATE public.asva_ai_budget_v1
SET request_id = COALESCE(request_id, operation_id),
    expires_at = COALESCE(expires_at, updated_at + interval '120 seconds')
WHERE kind = 'RESERVATION' AND status IN ('RESERVED', 'ATTEMPTED');

DO $request_id_preflight$
BEGIN
  IF EXISTS (
    SELECT request_id
    FROM public.asva_ai_budget_v1
    WHERE request_id IS NOT NULL
    GROUP BY request_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '55000',
      MESSAGE = 'AI_BUDGET_DUPLICATE_REQUEST_ID: reconcile duplicate legacy request IDs before applying this migration';
  END IF;
END
$request_id_preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS asva_ai_budget_v1_request_id_idx
  ON public.asva_ai_budget_v1 (request_id)
  WHERE request_id IS NOT NULL;

UPDATE public.asva_ai_budget_v1 AS control
SET active_reservation_ids = COALESCE((
  SELECT array_agg(reservation.id ORDER BY reservation.created_at)
  FROM public.asva_ai_budget_v1 AS reservation
  WHERE reservation.kind = 'RESERVATION'
    AND reservation.status IN ('RESERVED', 'ATTEMPTED')
), '{}'::text[])
WHERE control.id = 'control' AND control.kind = 'CONTROL';

CREATE OR REPLACE FUNCTION public.asva_ai_budget_guard(request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  action_name text := request->>'action';
  requested_table text := NULLIF(request->>'table', '');
  control_row public.asva_ai_budget_v1%ROWTYPE;
  day_row public.asva_ai_budget_v1%ROWTYPE;
  reservation_row public.asva_ai_budget_v1%ROWTYPE;
  expired_row public.asva_ai_budget_v1%ROWTYPE;
  reservation_id text;
  operation_id text;
  request_id text;
  lookup_request_id text;
  lookup_operation_id text;
  requested_day date;
  requested_now timestamptz := COALESCE(NULLIF(request->>'now', '')::timestamptz, clock_timestamp());
  requested_status text;
  release_active boolean;
  uncertain_result boolean;
  input_tokens_val integer;
  output_tokens_val integer;
  used_today integer;
  lease_seconds integer := GREATEST(60, LEAST(COALESCE((request->>'leaseSeconds')::integer, 120), 600));
  max_concurrent integer;
  reclaimed_count integer := 0;
  role_claims jsonb;
  role_name text;
BEGIN
  BEGIN
    role_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    role_claims := NULL;
  END;
  role_name := COALESCE(role_claims->>'role', '');
  IF current_user NOT IN ('service_role', 'cloudbase_authenticator')
     AND role_name NOT IN ('service_role', 'asva_api') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'AI_BUDGET_RPC_ROLE_DENIED';
  END IF;
  IF requested_table IS NOT NULL AND requested_table <> 'asva_ai_budget_v1' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'AI_BUDGET_TABLE_INVALID';
  END IF;
  IF action_name IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'AI_BUDGET_ACTION_INVALID';
  END IF;

  SELECT * INTO control_row
  FROM public.asva_ai_budget_v1
  WHERE id = 'control' AND kind = 'CONTROL'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'AI_BUDGET_CONTROL_MISSING';
  END IF;

  IF action_name = 'control' THEN
    RETURN jsonb_build_object(
      'id', control_row.id, 'kind', control_row.kind, 'mode', control_row.mode,
      'quotaDay', control_row.quota_day, 'used', control_row.used,
      'active', control_row.active, 'activeOperationId', COALESCE(control_row.active_operation_id, ''),
      'activeReservationIds', COALESCE(control_row.active_reservation_ids, '{}'::text[])
    );
  ELSIF action_name = 'set_control' THEN
    IF NULLIF(request->>'actorId', '') IS NULL OR request->>'mode' NOT IN ('ENABLED', 'PAUSED', 'DISABLED') THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_CONTROL_INVALID', 'message', 'AI 管理状态无效。', 'status', 400));
    END IF;
    UPDATE public.asva_ai_budget_v1
    SET mode = request->>'mode', actor_id = request->>'actorId', updated_at = requested_now
    WHERE id = 'control';
    RETURN jsonb_build_object('id', 'control', 'kind', 'CONTROL', 'mode', request->>'mode', 'quotaDay', control_row.quota_day, 'used', control_row.used, 'active', control_row.active, 'activeOperationId', COALESCE(control_row.active_operation_id, ''), 'updatedBy', request->>'actorId');
  ELSIF action_name IN ('status', 'reclaim_expired', 'reserve') THEN
    -- Reap only reservations beyond their explicit safe execution lease. The
    -- control row lock makes the active counter and reservation list atomic.
    FOR expired_row IN
      SELECT reservation.*
      FROM public.asva_ai_budget_v1 AS reservation
      WHERE reservation.kind = 'RESERVATION'
        AND reservation.status IN ('RESERVED', 'ATTEMPTED')
        AND reservation.expires_at IS NOT NULL
        AND reservation.expires_at <= requested_now
      ORDER BY reservation.expires_at, reservation.created_at
      FOR UPDATE
    LOOP
      UPDATE public.asva_ai_budget_v1
      SET active = active - 1,
          active_reservation_ids = array_remove(COALESCE(active_reservation_ids, '{}'::text[]), expired_row.id),
          active_operation_id = NULLIF((array_remove(COALESCE(active_reservation_ids, '{}'::text[]), expired_row.id))[1], ''),
          updated_at = requested_now
      WHERE id = 'control' AND active > 0 AND active_reservation_ids @> ARRAY[expired_row.id]
      RETURNING * INTO control_row;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '55000',
          MESSAGE = 'AI_BUDGET_CONCURRENCY_UNKNOWN: expired reservation is missing from the global active list';
      END IF;

      UPDATE public.asva_ai_budget_v1
      SET active = active - 1, updated_at = requested_now
      WHERE id = concat('day:', expired_row.day::text) AND kind = 'DAY' AND active > 0
      RETURNING * INTO day_row;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '55000',
          MESSAGE = 'AI_BUDGET_DAY_COUNTER_UNKNOWN: expired reservation has no daily counter';
      END IF;

      UPDATE public.asva_ai_budget_v1
      SET status = 'FAILED', reclaimed_at = requested_now, completed_at = requested_now,
          updated_at = requested_now, uncertain_result = false
      WHERE id = expired_row.id AND status IN ('RESERVED', 'ATTEMPTED');
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '55000',
          MESSAGE = 'AI_BUDGET_RESERVATION_UNKNOWN: expired reservation changed during reclaim';
      END IF;
      reclaimed_count := reclaimed_count + 1;
    END LOOP;
    IF action_name = 'reclaim_expired' THEN
      RETURN jsonb_build_object('ok', true, 'reclaimed', reclaimed_count, 'active', control_row.active);
    ELSIF action_name = 'status' THEN
      lookup_request_id := NULLIF(request->>'requestId', '');
      lookup_operation_id := NULLIF(request->>'operationId', '');
      SELECT * INTO reservation_row
      FROM public.asva_ai_budget_v1 AS reservation
      WHERE reservation.kind = 'RESERVATION'
        AND ((lookup_request_id IS NOT NULL AND reservation.request_id = lookup_request_id)
          OR (lookup_operation_id IS NOT NULL AND reservation.operation_id = lookup_operation_id))
      ORDER BY created_at DESC
      LIMIT 1;
      IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;
      RETURN jsonb_build_object(
        'found', true, 'requestId', reservation_row.request_id, 'operationId', reservation_row.operation_id,
        'sourceId', reservation_row.source_id, 'actorId', reservation_row.actor_id,
        'status', reservation_row.status, 'uncertain', reservation_row.uncertain_result,
        'expiresAt', reservation_row.expires_at, 'updatedAt', reservation_row.updated_at,
        'reclaimedAt', reservation_row.reclaimed_at);
    END IF;

    operation_id := NULLIF(request->>'operationId', '');
    request_id := NULLIF(request->>'requestId', '');
    reservation_id := NULLIF(request->>'reservationId', '');
    requested_day := NULLIF(request->>'day', '')::date;
    IF operation_id IS NULL OR reservation_id IS NULL OR requested_day IS NULL
       OR NULLIF(request->>'sourceId', '') IS NULL OR NULLIF(request->>'sourceVersion', '') IS NULL
       OR NULLIF(request->>'actorId', '') IS NULL THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_RESERVATION_INVALID', 'message', 'AI 额度预留参数无效。', 'status', 400));
    END IF;
    SELECT * INTO reservation_row FROM public.asva_ai_budget_v1 WHERE id = reservation_id FOR UPDATE;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'duplicate', true,
        'state', CASE WHEN reservation_row.status IN ('RESERVED', 'ATTEMPTED') THEN 'IN_PROGRESS' ELSE reservation_row.status END,
        'retryable', reservation_row.status = 'FAILED' AND NOT reservation_row.uncertain_result,
        'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'requestId', reservation_row.request_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', reservation_row.status, 'uncertain', reservation_row.uncertain_result, 'createdAt', reservation_row.created_at, 'updatedAt', reservation_row.updated_at, 'expiresAt', reservation_row.expires_at));
    END IF;

    -- Idempotency also applies at the business-operation level: a fresh client
    -- request ID must not start a second model call for the same customer/view
    -- while its earlier reservation is still active. The three customer views
    -- use distinct source IDs and therefore remain independently concurrent.
    SELECT * INTO reservation_row
    FROM public.asva_ai_budget_v1 AS reservation
    WHERE reservation.kind = 'RESERVATION'
      AND reservation.source_id = request->>'sourceId'
      AND reservation.status IN ('RESERVED', 'ATTEMPTED')
    ORDER BY reservation.created_at DESC
    LIMIT 1
    FOR UPDATE;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'duplicate', true,
        'state', 'IN_PROGRESS',
        'retryable', false,
        'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'requestId', reservation_row.request_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', reservation_row.status, 'uncertain', reservation_row.uncertain_result, 'createdAt', reservation_row.created_at, 'updatedAt', reservation_row.updated_at, 'expiresAt', reservation_row.expires_at)
      );
    END IF;

    IF control_row.mode <> 'ENABLED' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI_BUDGET_EMERGENCY_PAUSED' ELSE 'AI_BUDGET_CONTROL_DISABLED' END, 'message', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI 整理已被管理员紧急暂停。' ELSE 'AI 整理尚未由管理员启用。' END, 'status', 409));
    END IF;
    max_concurrent := LEAST(COALESCE((request->>'maxConcurrent')::integer, 0), 3);
    IF max_concurrent < 1 THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_LIMIT_INVALID', 'message', 'AI 额度限制尚未配置。', 'status', 409));
    END IF;
    IF control_row.active >= max_concurrent THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'ON_DEMAND_AI_CONCURRENCY_REACHED', 'message', 'AI 整理并发已达上限，请稍后查看结果。', 'status', 429));
    END IF;
    used_today := CASE WHEN control_row.quota_day = requested_day THEN control_row.used ELSE 0 END;
    IF used_today >= LEAST(COALESCE((request->>'dailyLimit')::integer, 0), 100) THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'ON_DEMAND_AI_DAILY_LIMIT_REACHED', 'message', '今日按需 AI 整理额度已用完。', 'status', 429));
    END IF;
    UPDATE public.asva_ai_budget_v1
    SET quota_day = requested_day, used = used_today + 1, active = control_row.active + 1,
        active_reservation_ids = array_append(COALESCE(active_reservation_ids, '{}'::text[]), reservation_id),
        active_operation_id = COALESCE(active_operation_id, reservation_id), updated_at = requested_now
    WHERE id = 'control';
    INSERT INTO public.asva_ai_budget_v1 (id, kind, day, used, active, operation_id, source_id, source_version, actor_id, status, created_at, updated_at)
    VALUES (concat('day:', requested_day::text), 'DAY', requested_day, used_today + 1, 1, NULL, NULL, NULL, NULL, NULL, requested_now, requested_now)
    ON CONFLICT (id) DO UPDATE SET used = EXCLUDED.used, active = public.asva_ai_budget_v1.active + 1, updated_at = EXCLUDED.updated_at;
    INSERT INTO public.asva_ai_budget_v1 (id, kind, request_id, operation_id, source_id, source_version, actor_id, day, status, expires_at, created_at, updated_at)
    VALUES (reservation_id, 'RESERVATION', request_id, operation_id, request->>'sourceId', request->>'sourceVersion', request->>'actorId', requested_day, 'RESERVED', requested_now + make_interval(secs => lease_seconds), requested_now, requested_now);
    RETURN jsonb_build_object('duplicate', false, 'state', 'RESERVED', 'reservation', jsonb_build_object('_id', reservation_id, 'operationId', operation_id, 'requestId', request_id, 'sourceId', request->>'sourceId', 'sourceVersion', request->>'sourceVersion', 'actorId', request->>'actorId', 'day', requested_day, 'status', 'RESERVED', 'createdAt', requested_now, 'updatedAt', requested_now, 'expiresAt', requested_now + make_interval(secs => lease_seconds)));
  ELSIF action_name = 'mark_attempted' THEN
    reservation_id := NULLIF(request->'reservation'->>'_id', '');
    IF reservation_id IS NULL THEN reservation_id := NULLIF(request->'reservation'->>'operationId', ''); END IF;
    IF control_row.mode <> 'ENABLED' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI_BUDGET_EMERGENCY_PAUSED' ELSE 'AI_BUDGET_CONTROL_DISABLED' END, 'message', 'AI 整理当前不可用。', 'status', 409));
    END IF;
    SELECT * INTO reservation_row FROM public.asva_ai_budget_v1 WHERE id = reservation_id FOR UPDATE;
    IF NOT FOUND OR reservation_row.status <> 'RESERVED' OR NOT (COALESCE(control_row.active_reservation_ids, '{}'::text[]) @> ARRAY[reservation_id]) THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_RESERVATION_UNKNOWN', 'message', 'AI 额度预留状态无法确认。', 'status', 503));
    END IF;
    UPDATE public.asva_ai_budget_v1 SET status = 'ATTEMPTED', attempted_at = requested_now, updated_at = requested_now WHERE id = reservation_id;
    RETURN jsonb_build_object('ok', true);
  ELSIF action_name = 'complete' THEN
    reservation_id := NULLIF(request->'reservation'->>'_id', '');
    IF reservation_id IS NULL THEN reservation_id := NULLIF(request->'reservation'->>'operationId', ''); END IF;
    requested_status := request->>'status';
    release_active := COALESCE((request->>'releaseActive')::boolean, false);
    uncertain_result := COALESCE((request->>'uncertain')::boolean, false);
    input_tokens_val := GREATEST(0, COALESCE((request->>'inputTokens')::integer, 0));
    output_tokens_val := GREATEST(0, COALESCE((request->>'outputTokens')::integer, 0));
    IF requested_status NOT IN ('SUCCEEDED', 'FAILED') THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_COMPLETION_INVALID', 'message', 'AI 额度完成状态无效。', 'status', 400));
    END IF;
    SELECT * INTO reservation_row FROM public.asva_ai_budget_v1 WHERE id = reservation_id FOR UPDATE;
    IF NOT FOUND OR reservation_row.status <> 'ATTEMPTED' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_RESERVATION_UNKNOWN', 'message', 'AI 额度完成状态无法确认。', 'status', 503));
    END IF;
    IF uncertain_result OR NOT release_active THEN
      -- A caller that cannot release the token must remain safely reclaimable,
      -- including older API versions that do not yet send uncertain=true.
      UPDATE public.asva_ai_budget_v1
      SET uncertain_result = true,
          input_tokens = input_tokens_val,
          output_tokens = output_tokens_val,
          estimated_cost_usd = (input_tokens_val * 0.00000014 + output_tokens_val * 0.00000028),
          updated_at = requested_now
      WHERE id = reservation_id;
      RETURN jsonb_build_object('ok', true, 'status', 'ATTEMPTED', 'active', true);
    END IF;

    -- Release counters first. If either invariant is broken, the reservation
    -- remains ATTEMPTED and the transaction can be safely retried/reconciled.
    UPDATE public.asva_ai_budget_v1
    SET active = active - 1,
        active_reservation_ids = array_remove(COALESCE(active_reservation_ids, '{}'::text[]), reservation_id),
        active_operation_id = NULLIF((array_remove(COALESCE(active_reservation_ids, '{}'::text[]), reservation_id))[1], ''),
        updated_at = requested_now
    WHERE id = 'control' AND active > 0 AND active_reservation_ids @> ARRAY[reservation_id]
    RETURNING * INTO control_row;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_CONCURRENCY_UNKNOWN', 'message', 'AI 全局并发令牌无法确认。', 'status', 503));
    END IF;

    UPDATE public.asva_ai_budget_v1
    SET active = active - 1, updated_at = requested_now
    WHERE id = concat('day:', reservation_row.day::text) AND kind = 'DAY' AND active > 0
    RETURNING * INTO day_row;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '55000',
        MESSAGE = 'AI_BUDGET_DAY_COUNTER_UNKNOWN: reservation has no daily counter';
    END IF;

    UPDATE public.asva_ai_budget_v1
    SET status = requested_status,
        uncertain_result = false,
        input_tokens = input_tokens_val,
        output_tokens = output_tokens_val,
        estimated_cost_usd = (input_tokens_val * 0.00000014 + output_tokens_val * 0.00000028),
        completed_at = requested_now,
        updated_at = requested_now
    WHERE id = reservation_id AND status = 'ATTEMPTED';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '55000',
        MESSAGE = 'AI_BUDGET_RESERVATION_UNKNOWN: reservation changed during completion';
    END IF;
    RETURN jsonb_build_object('ok', true);
  ELSIF action_name = 'daily_stats' THEN
    requested_day := NULLIF(request->>'day', '')::date;
    IF requested_day IS NULL THEN
      requested_day := (now() AT TIME ZONE 'Asia/Shanghai')::date;
    END IF;
    SELECT * INTO day_row
    FROM public.asva_ai_budget_v1
    WHERE id = concat('day:', requested_day::text) AND kind = 'DAY';
    IF NOT FOUND THEN
      RETURN jsonb_build_object('day', requested_day, 'used', 0, 'successCount', 0, 'failCount', 0,
        'pendingCount', 0, 'totalInputTokens', 0, 'totalOutputTokens', 0, 'estimatedCostUsd', 0);
    END IF;
    RETURN jsonb_build_object(
      'day', requested_day,
      'used', COALESCE(day_row.used, 0),
      'successCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status = 'SUCCEEDED'),
      'failCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status = 'FAILED'),
      'pendingCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status IN ('RESERVED', 'ATTEMPTED')),
      'totalInputTokens', COALESCE((SELECT sum(input_tokens) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0),
      'totalOutputTokens', COALESCE((SELECT sum(output_tokens) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0),
      'estimatedCostUsd', COALESCE((SELECT sum(estimated_cost_usd) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0)
    );
  ELSE
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'AI_BUDGET_ACTION_INVALID';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.asva_ai_budget_guard(jsonb) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.asva_ai_budget_guard(jsonb) TO service_role;

COMMIT;
