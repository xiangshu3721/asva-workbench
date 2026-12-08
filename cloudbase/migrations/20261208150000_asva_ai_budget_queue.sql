-- Durable bounded queue for the shared AI budget.
-- This migration is intentionally separate from the production release and
-- must be applied and verified in a non-production PostgreSQL environment first.
BEGIN;

ALTER TABLE public.asva_ai_budget_v1 DROP CONSTRAINT IF EXISTS asva_ai_budget_v1_status_check;
ALTER TABLE public.asva_ai_budget_v1 ADD CONSTRAINT asva_ai_budget_v1_status_check
  CHECK (status IN ('QUEUED', 'RESERVED', 'ATTEMPTED', 'SUCCEEDED', 'FAILED'));

CREATE OR REPLACE FUNCTION public.asva_ai_budget_guard_queue(request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  action_name text := request->>'action';
  control_row public.asva_ai_budget_v1%ROWTYPE;
  reservation_row public.asva_ai_budget_v1%ROWTYPE;
  reservation_id text := NULLIF(COALESCE(request->>'reservationId', request->'reservation'->>'_id', request->'reservation'->>'operationId'), '');
  operation_id text := NULLIF(COALESCE(request->>'operationId', request->'reservation'->>'operationId'), '');
  requested_day date := NULLIF(COALESCE(request->>'day', request->'reservation'->>'day'), '')::date;
  requested_now timestamptz := COALESCE(NULLIF(request->>'now', '')::timestamptz, clock_timestamp());
  requested_max integer := LEAST(COALESCE((request->>'maxConcurrent')::integer, 0), 2);
  requested_limit integer := LEAST(COALESCE((request->>'dailyLimit')::integer, 0), 100);
  used_today integer;
  role_claims jsonb;
  role_name text;
BEGIN
  BEGIN role_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb; EXCEPTION WHEN others THEN role_claims := NULL; END;
  role_name := COALESCE(role_claims->>'role', '');
  IF current_user NOT IN ('service_role', 'cloudbase_authenticator') AND role_name NOT IN ('service_role', 'asva_api') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'AI_BUDGET_RPC_ROLE_DENIED';
  END IF;
  IF NULLIF(request->>'table', '') IS NOT NULL AND request->>'table' <> 'asva_ai_budget_v1' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'AI_BUDGET_TABLE_INVALID';
  END IF;
  SELECT * INTO control_row FROM public.asva_ai_budget_v1 WHERE id = 'control' AND kind = 'CONTROL' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'AI_BUDGET_CONTROL_MISSING'; END IF;

  SELECT * INTO reservation_row FROM public.asva_ai_budget_v1 WHERE id = reservation_id FOR UPDATE;
  IF action_name = 'daily_stats' THEN
    requested_day := COALESCE(NULLIF(request->>'day', '')::date, (requested_now AT TIME ZONE 'Asia/Shanghai')::date);
    RETURN jsonb_build_object(
      'day', requested_day,
      'used', CASE WHEN control_row.quota_day = requested_day THEN COALESCE(control_row.used, 0) ELSE 0 END,
      'activeCount', COALESCE(control_row.active, 0),
      'successCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status = 'SUCCEEDED'),
      'failCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status = 'FAILED'),
      'pendingCount', (SELECT count(*) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION' AND status IN ('QUEUED', 'RESERVED', 'ATTEMPTED')),
      'totalInputTokens', COALESCE((SELECT sum(input_tokens) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0),
      'totalOutputTokens', COALESCE((SELECT sum(output_tokens) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0),
      'estimatedCostUsd', COALESCE((SELECT sum(estimated_cost_usd) FROM public.asva_ai_budget_v1 WHERE day = requested_day AND kind = 'RESERVATION'), 0)
    );
  ELSIF action_name = 'enqueue' THEN
    IF operation_id IS NULL OR reservation_id IS NULL OR requested_day IS NULL OR NULLIF(request->>'sourceId', '') IS NULL OR NULLIF(request->>'sourceVersion', '') IS NULL OR NULLIF(request->>'actorId', '') IS NULL THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_RESERVATION_INVALID', 'message', 'AI 排队参数无效。', 'status', 400));
    END IF;
    IF FOUND THEN
      IF reservation_row.operation_id <> operation_id OR reservation_row.source_id <> request->>'sourceId' OR reservation_row.source_version <> request->>'sourceVersion' OR reservation_row.actor_id <> request->>'actorId' THEN
        RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_OPERATION_CONFLICT', 'message', '同一操作编号对应的 AI 任务参数不一致。', 'status', 409));
      END IF;
      RETURN jsonb_build_object('duplicate', true, 'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', reservation_row.status, 'createdAt', reservation_row.created_at, 'updatedAt', reservation_row.updated_at));
    END IF;
    IF control_row.mode <> 'ENABLED' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI_BUDGET_EMERGENCY_PAUSED' ELSE 'AI_BUDGET_CONTROL_DISABLED' END, 'message', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI 整理已被管理员紧急暂停。' ELSE 'AI 整理尚未由管理员启用。' END, 'status', 409));
    END IF;
    used_today := CASE WHEN control_row.quota_day = requested_day THEN control_row.used ELSE 0 END;
    IF requested_limit < 1 OR requested_max < 1 THEN RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_LIMIT_INVALID', 'message', 'AI 额度限制尚未配置。', 'status', 409)); END IF;
    IF used_today >= requested_limit THEN RETURN jsonb_build_object('error', jsonb_build_object('code', 'ON_DEMAND_AI_DAILY_LIMIT_REACHED', 'message', '今日按需 AI 整理额度已用完。', 'status', 429)); END IF;
    INSERT INTO public.asva_ai_budget_v1 (id, kind, operation_id, source_id, source_version, actor_id, day, status, created_at, updated_at)
    VALUES (reservation_id, 'RESERVATION', operation_id, request->>'sourceId', request->>'sourceVersion', request->>'actorId', requested_day, 'QUEUED', requested_now, requested_now);
    RETURN jsonb_build_object('duplicate', false, 'queued', true, 'reservation', jsonb_build_object('_id', reservation_id, 'operationId', operation_id, 'sourceId', request->>'sourceId', 'sourceVersion', request->>'sourceVersion', 'actorId', request->>'actorId', 'day', requested_day, 'status', 'QUEUED', 'createdAt', requested_now, 'updatedAt', requested_now));
  ELSIF action_name = 'claim' THEN
    IF NOT FOUND THEN RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_QUEUE_UNKNOWN', 'message', 'AI 排队任务不存在。', 'status', 503)); END IF;
    IF reservation_row.status <> 'QUEUED' THEN
      RETURN jsonb_build_object('duplicate', true, 'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', reservation_row.status, 'createdAt', reservation_row.created_at, 'updatedAt', reservation_row.updated_at));
    END IF;
    IF control_row.mode <> 'ENABLED' THEN RETURN jsonb_build_object('error', jsonb_build_object('code', CASE WHEN control_row.mode = 'PAUSED' THEN 'AI_BUDGET_EMERGENCY_PAUSED' ELSE 'AI_BUDGET_CONTROL_DISABLED' END, 'message', 'AI 整理当前已暂停。', 'status', 409)); END IF;
    IF requested_max < 1 THEN RETURN jsonb_build_object('error', jsonb_build_object('code', 'AI_BUDGET_LIMIT_INVALID', 'message', 'AI 额度限制尚未配置。', 'status', 409)); END IF;
    IF control_row.active >= requested_max THEN RETURN jsonb_build_object('queued', true, 'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'status', 'QUEUED')); END IF;
    used_today := CASE WHEN control_row.quota_day = reservation_row.day THEN control_row.used ELSE 0 END;
    IF used_today >= requested_limit THEN RETURN jsonb_build_object('error', jsonb_build_object('code', 'ON_DEMAND_AI_DAILY_LIMIT_REACHED', 'message', '今日按需 AI 整理额度已用完。', 'status', 429)); END IF;
    UPDATE public.asva_ai_budget_v1 SET quota_day = reservation_row.day, used = used_today + 1, active = control_row.active + 1, active_operation_id = reservation_row.id, updated_at = requested_now WHERE id = 'control';
    INSERT INTO public.asva_ai_budget_v1 (id, kind, day, used, active, created_at, updated_at) VALUES (concat('day:', reservation_row.day::text), 'DAY', reservation_row.day, used_today + 1, 1, requested_now, requested_now) ON CONFLICT (id) DO UPDATE SET used = EXCLUDED.used, active = LEAST(2, public.asva_ai_budget_v1.active + 1), updated_at = EXCLUDED.updated_at;
    UPDATE public.asva_ai_budget_v1 SET status = 'RESERVED', updated_at = requested_now WHERE id = reservation_row.id;
    RETURN jsonb_build_object('duplicate', false, 'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', 'RESERVED', 'createdAt', reservation_row.created_at, 'updatedAt', requested_now));
  ELSIF action_name = 'recover_expired' THEN
    IF NOT FOUND OR reservation_row.status <> 'ATTEMPTED' OR reservation_row.updated_at >= requested_now - make_interval(secs => GREATEST(COALESCE((request->>'leaseSeconds')::integer, 150), 60)) THEN
      RETURN jsonb_build_object('recovered', false);
    END IF;
    UPDATE public.asva_ai_budget_v1 SET status = 'QUEUED', attempted_at = NULL, updated_at = requested_now WHERE id = reservation_row.id;
    IF control_row.active > 0 THEN UPDATE public.asva_ai_budget_v1 SET active = active - 1, active_operation_id = NULL, updated_at = requested_now WHERE id = 'control'; END IF;
    IF reservation_row.day IS NOT NULL THEN UPDATE public.asva_ai_budget_v1 SET active = GREATEST(0, active - 1), updated_at = requested_now WHERE id = concat('day:', reservation_row.day::text); END IF;
    RETURN jsonb_build_object('recovered', true, 'reservation', jsonb_build_object('_id', reservation_row.id, 'operationId', reservation_row.operation_id, 'sourceId', reservation_row.source_id, 'sourceVersion', reservation_row.source_version, 'actorId', reservation_row.actor_id, 'day', reservation_row.day, 'status', 'QUEUED'));
  ELSE
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'AI_BUDGET_QUEUE_ACTION_INVALID';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.asva_ai_budget_guard_queue(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asva_ai_budget_guard_queue(jsonb) TO service_role;
COMMIT;
