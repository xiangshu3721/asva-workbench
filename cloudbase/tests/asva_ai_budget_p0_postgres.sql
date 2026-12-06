\set ON_ERROR_STOP on
SET request.jwt.claims = '{"role":"service_role"}';

DO $ai_budget_test$
DECLARE
  v_result jsonb;
  v_status jsonb;
  v_control jsonb;
  v_day date := DATE '2026-12-06';
  v_now timestamptz := TIMESTAMPTZ '2026-12-06 01:00:00+00';
  v_reservation_id text;
  v_active integer;
  v_used integer;
  v_prev_active integer;
  v_prev_used integer;
  v_i integer;
BEGIN
  -- Verify the forward migration backfilled legacy in-flight work.
  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status',
    'requestId', 'legacy-operation-1',
    'now', '2026-12-06T00:00:30+00:00'
  ));
  IF v_status->>'found' IS DISTINCT FROM 'true'
     OR v_status->>'requestId' IS DISTINCT FROM 'legacy-operation-1'
     OR v_status->>'status' IS DISTINCT FROM 'ATTEMPTED'
     OR (v_status->>'expiresAt')::timestamptz <> TIMESTAMPTZ '2026-12-06 00:02:00+00' THEN
    RAISE EXCEPTION 'legacy reservation backfill failed: %', v_status;
  END IF;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status',
    'requestId', 'legacy-operation-prev-day',
    'now', '2026-12-06T00:00:30+00:00'
  ));
  IF v_status->>'found' IS DISTINCT FROM 'true'
     OR v_status->>'requestId' IS DISTINCT FROM 'legacy-operation-prev-day'
     OR v_status->>'status' IS DISTINCT FROM 'ATTEMPTED'
     OR (v_status->>'expiresAt')::timestamptz <> TIMESTAMPTZ '2026-12-06 00:01:00+00' THEN
    RAISE EXCEPTION 'previous-day legacy reservation backfill failed: %', v_status;
  END IF;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF (v_control->>'active')::integer <> 2
     OR (v_control->>'used')::integer <> 2
     OR COALESCE(v_control->'activeReservationIds' @> '["legacy-reservation-1"]'::jsonb, false) IS NOT TRUE
     OR COALESCE(v_control->'activeReservationIds' @> '["legacy-reservation-prev-day"]'::jsonb, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'cross-day legacy control state backfill failed: %', v_control;
  END IF;

  -- Reclaim the legacy lease exactly once; daily usage must not be refunded.
  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reclaim_expired',
    'now', '2026-12-06T00:02:01+00:00'
  ));
  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  SELECT active, used INTO v_active, v_used
  FROM public.asva_ai_budget_v1
  WHERE id = 'day:2026-12-06' AND kind = 'DAY';
  SELECT active, used INTO v_prev_active, v_prev_used
  FROM public.asva_ai_budget_v1
  WHERE id = 'day:2026-12-05' AND kind = 'DAY';
  IF (v_control->>'active')::integer <> 0
     OR (v_control->>'used')::integer <> 2
     OR v_active <> 0 OR v_used <> 2
     OR v_prev_active <> 0 OR v_prev_used <> 1 THEN
    RAISE EXCEPTION 'cross-day legacy lease reclaim changed counters incorrectly: control %, current-day active/used %/%, previous-day active/used %/%',
      v_control, v_active, v_used, v_prev_active, v_prev_used;
  END IF;

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status',
    'requestId', 'legacy-operation-1',
    'now', '2026-12-06T00:02:02+00:00'
  ));
  IF v_status->>'status' IS DISTINCT FROM 'FAILED'
     OR v_status->>'uncertain' IS DISTINCT FROM 'false'
     OR v_status->>'reclaimedAt' IS NULL THEN
    RAISE EXCEPTION 'legacy reservation was not marked reclaimed: %', v_status;
  END IF;

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status',
    'requestId', 'legacy-operation-prev-day',
    'now', '2026-12-06T00:02:02+00:00'
  ));
  IF v_status->>'status' IS DISTINCT FROM 'FAILED'
     OR v_status->>'reclaimedAt' IS NULL THEN
    RAISE EXCEPTION 'previous-day legacy reservation was not reclaimed: %', v_status;
  END IF;

  -- A second reclaim must be idempotent.
  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reclaim_expired',
    'now', '2026-12-06T00:02:02+00:00'
  ));
  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF (v_control->>'active')::integer <> 0 OR (v_control->>'used')::integer <> 2 THEN
    RAISE EXCEPTION 'repeated reclaim changed counters: %', v_control;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'set_control', 'actorId', 'ci-test', 'mode', 'ENABLED',
    'now', v_now
  ));
  IF v_result->>'mode' IS DISTINCT FROM 'ENABLED' THEN
    RAISE EXCEPTION 'failed to enable synthetic AI budget control: %', v_result;
  END IF;

  -- A request retry must reuse the same reservation and must not charge twice.
  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-success', 'requestId', 'req-success',
    'reservationId', 'res-success', 'sourceId', 'customer:ci:success',
    'sourceVersion', 'fp-success', 'actorId', 'ci-test', 'day', v_day,
    'now', v_now, 'dailyLimit', 100, 'maxConcurrent', 3, 'leaseSeconds', 60
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'first reservation was not created: %', v_result;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-success', 'requestId', 'req-success',
    'reservationId', 'res-success', 'sourceId', 'customer:ci:success',
    'sourceVersion', 'fp-success', 'actorId', 'ci-test', 'day', v_day,
    'now', v_now, 'dailyLimit', 100, 'maxConcurrent', 3, 'leaseSeconds', 60
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'true'
     OR v_result->'reservation'->>'status' <> 'RESERVED' THEN
    RAISE EXCEPTION 'same-request retry was not idempotent: %', v_result;
  END IF;

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status', 'requestId', 'req-success', 'now', '2026-12-06T01:00:01+00:00'
  ));
  IF v_status->>'found' IS DISTINCT FROM 'true' OR v_status->>'status' IS DISTINCT FROM 'RESERVED'
     OR v_status->>'sourceId' IS DISTINCT FROM 'customer:ci:success' THEN
    RAISE EXCEPTION 'request status lookup failed: %', v_status;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'mark_attempted',
    'reservation', jsonb_build_object('_id', 'res-success'),
    'now', v_now + INTERVAL '1 second'
  ));
  IF v_result->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'mark_attempted failed: %', v_result;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'complete', 'reservation', jsonb_build_object('_id', 'res-success'),
    'status', 'SUCCEEDED', 'releaseActive', true,
    'inputTokens', 1234, 'outputTokens', 567,
    'now', v_now + INTERVAL '2 seconds'
  ));
  IF v_result->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'successful completion failed: %', v_result;
  END IF;

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status', 'requestId', 'req-success', 'now', '2026-12-06T01:00:03+00:00'
  ));
  IF v_status->>'status' IS DISTINCT FROM 'SUCCEEDED' THEN
    RAISE EXCEPTION 'successful terminal status missing: %', v_status;
  END IF;

  -- An uncertain model result retains its active token until the lease expires.
  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-uncertain', 'requestId', 'req-uncertain',
    'reservationId', 'res-uncertain', 'sourceId', 'customer:ci:uncertain',
    'sourceVersion', 'fp-uncertain', 'actorId', 'ci-test', 'day', v_day,
    'now', v_now + INTERVAL '1 minute', 'dailyLimit', 100,
    'maxConcurrent', 3, 'leaseSeconds', 60
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'uncertain reservation was not created: %', v_result;
  END IF;

  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'mark_attempted',
    'reservation', jsonb_build_object('_id', 'res-uncertain'),
    'now', v_now + INTERVAL '1 minute 1 second'
  ));
  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'complete', 'reservation', jsonb_build_object('_id', 'res-uncertain'),
    'status', 'FAILED', 'releaseActive', false,
    'inputTokens', 11, 'outputTokens', 22,
    'now', v_now + INTERVAL '1 minute 2 seconds'
  ));

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status', 'requestId', 'req-uncertain', 'now', '2026-12-06T01:01:03+00:00'
  ));
  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF v_status->>'status' IS DISTINCT FROM 'ATTEMPTED'
     OR v_status->>'uncertain' IS DISTINCT FROM 'true'
     OR (v_control->>'active')::integer <> 1 THEN
    RAISE EXCEPTION 'uncertain result released its token too early: status %, control %',
      v_status, v_control;
  END IF;

  v_status := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'status', 'requestId', 'req-uncertain',
    'now', '2026-12-06T01:02:01+00:00'
  ));
  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  SELECT active, used INTO v_active, v_used
  FROM public.asva_ai_budget_v1
  WHERE id = 'day:2026-12-06' AND kind = 'DAY';
  IF v_status->>'status' IS DISTINCT FROM 'FAILED'
     OR v_status->>'uncertain' IS DISTINCT FROM 'false'
     OR v_status->>'reclaimedAt' IS NULL
     OR (v_control->>'active')::integer <> 0
     OR (v_control->>'used')::integer <> 4
     OR v_active <> 0 OR v_used <> 4 THEN
    RAISE EXCEPTION 'uncertain lease reclaim failed or refunded quota: status %, control %, day active %, day used %',
      v_status, v_control, v_active, v_used;
  END IF;

  -- Three independent reservations may run concurrently; a fourth is rejected.
  FOR v_i IN 1..3 LOOP
    v_reservation_id := format('res-concurrency-%s', v_i);
    v_result := public.asva_ai_budget_guard(jsonb_build_object(
      'action', 'reserve',
      'operationId', format('op-concurrency-%s', v_i),
      'requestId', format('req-concurrency-%s', v_i),
      'reservationId', v_reservation_id,
      'sourceId', format('customer:ci:concurrency:%s', v_i),
      'sourceVersion', 'fp-concurrency',
      'actorId', 'ci-test', 'day', v_day,
      'now', '2026-12-06T01:03:00+00:00',
      'dailyLimit', 100, 'maxConcurrent', 3, 'leaseSeconds', 120
    ));
    IF v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'concurrent reservation % was rejected: %', v_i, v_result;
    END IF;
    v_result := public.asva_ai_budget_guard(jsonb_build_object(
      'action', 'mark_attempted',
      'reservation', jsonb_build_object('_id', v_reservation_id),
      'now', '2026-12-06T01:03:01+00:00'
    ));
    IF v_result->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'concurrent reservation % could not be marked attempted: %', v_i, v_result;
    END IF;
  END LOOP;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF (v_control->>'active')::integer <> 3
     OR (v_control->>'used')::integer <> 7
     OR jsonb_array_length(v_control->'activeReservationIds') <> 3 THEN
    RAISE EXCEPTION 'three-way concurrency counters are wrong: %', v_control;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-concurrency-4', 'requestId', 'req-concurrency-4',
    'reservationId', 'res-concurrency-4', 'sourceId', 'customer:ci:concurrency:4',
    'sourceVersion', 'fp-concurrency', 'actorId', 'ci-test', 'day', v_day,
    'now', '2026-12-06T01:03:00+00:00',
    'dailyLimit', 100, 'maxConcurrent', 3, 'leaseSeconds', 120
  ));
  IF v_result->'error'->>'code' IS DISTINCT FROM 'ON_DEMAND_AI_CONCURRENCY_REACHED' THEN
    RAISE EXCEPTION 'fourth concurrent reservation was not rejected: %', v_result;
  END IF;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF (v_control->>'active')::integer <> 3 OR (v_control->>'used')::integer <> 7 THEN
    RAISE EXCEPTION 'rejected fourth reservation changed counters: %', v_control;
  END IF;

  FOR v_i IN 1..3 LOOP
    v_reservation_id := format('res-concurrency-%s', v_i);
    v_result := public.asva_ai_budget_guard(jsonb_build_object(
      'action', 'complete',
      'reservation', jsonb_build_object('_id', v_reservation_id),
      'status', 'SUCCEEDED', 'releaseActive', true,
      'now', '2026-12-06T01:04:00+00:00'
    ));
    IF v_result->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'concurrent reservation % completion failed: %', v_i, v_result;
    END IF;
  END LOOP;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  SELECT active, used INTO v_active, v_used
  FROM public.asva_ai_budget_v1
  WHERE id = 'day:2026-12-06' AND kind = 'DAY';
  IF (v_control->>'active')::integer <> 0
     OR (v_control->>'used')::integer <> 7
     OR v_active <> 0 OR v_used <> 7 THEN
    RAISE EXCEPTION 'completion did not release all active counters: control %, day active %, day used %',
      v_control, v_active, v_used;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'daily_stats', 'day', v_day
  ));
  IF COALESCE((v_result->>'used')::integer, -1) <> 7
     OR COALESCE((v_result->>'successCount')::integer, -1) <> 4
     OR COALESCE((v_result->>'failCount')::integer, -1) <> 2
     OR COALESCE((v_result->>'pendingCount')::integer, -1) <> 0
     OR COALESCE((v_result->>'totalInputTokens')::integer, -1) <> 1245
     OR COALESCE((v_result->>'totalOutputTokens')::integer, -1) <> 589
     OR ABS(COALESCE((v_result->>'estimatedCostUsd')::numeric, -1) - 0.000340) >= 0.000001 THEN
    RAISE EXCEPTION 'daily stats mismatch: %', v_result;
  END IF;

  -- A different request ID must not bypass the active reservation for the
  -- same customer/view. Once the original reservation completes, a new request
  -- for that source is allowed.
  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-source-lock-1', 'requestId', 'req-source-lock-1',
    'reservationId', 'res-source-lock-1', 'sourceId', 'customer:ci:source-lock',
    'sourceVersion', 'fp-source-lock-1', 'actorId', 'ci-test', 'day', DATE '2026-12-07',
    'now', '2026-12-07T01:00:00+00:00', 'dailyLimit', 100, 'maxConcurrent', 3
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'first source-scoped reservation was not created: %', v_result;
  END IF;

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-source-lock-2', 'requestId', 'req-source-lock-2',
    'reservationId', 'res-source-lock-2', 'sourceId', 'customer:ci:source-lock',
    'sourceVersion', 'fp-source-lock-2', 'actorId', 'ci-test', 'day', DATE '2026-12-07',
    'now', '2026-12-07T01:00:01+00:00', 'dailyLimit', 100, 'maxConcurrent', 3
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'true'
     OR v_result->'reservation'->>'requestId' IS DISTINCT FROM 'req-source-lock-1' THEN
    RAISE EXCEPTION 'new request ID bypassed active source reservation: %', v_result;
  END IF;

  v_control := public.asva_ai_budget_guard(jsonb_build_object('action', 'control'));
  IF (v_control->>'active')::integer <> 1 OR (v_control->>'used')::integer <> 1 THEN
    RAISE EXCEPTION 'source-scoped duplicate charged or reserved twice: %', v_control;
  END IF;

  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'mark_attempted',
    'reservation', jsonb_build_object('_id', 'res-source-lock-1'),
    'now', '2026-12-07T01:00:02+00:00'
  ));
  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'complete', 'reservation', jsonb_build_object('_id', 'res-source-lock-1'),
    'status', 'SUCCEEDED', 'releaseActive', true,
    'now', '2026-12-07T01:00:03+00:00'
  ));

  v_result := public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'reserve', 'operationId', 'op-source-lock-3', 'requestId', 'req-source-lock-3',
    'reservationId', 'res-source-lock-3', 'sourceId', 'customer:ci:source-lock',
    'sourceVersion', 'fp-source-lock-3', 'actorId', 'ci-test', 'day', DATE '2026-12-07',
    'now', '2026-12-07T01:00:04+00:00', 'dailyLimit', 100, 'maxConcurrent', 3
  ));
  IF v_result->>'duplicate' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'source reservation did not unlock after completion: %', v_result;
  END IF;
  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'mark_attempted',
    'reservation', jsonb_build_object('_id', 'res-source-lock-3'),
    'now', '2026-12-07T01:00:05+00:00'
  ));
  PERFORM public.asva_ai_budget_guard(jsonb_build_object(
    'action', 'complete', 'reservation', jsonb_build_object('_id', 'res-source-lock-3'),
    'status', 'SUCCEEDED', 'releaseActive', true,
    'now', '2026-12-07T01:00:06+00:00'
  ));

  -- The database constraint must enforce the same hard concurrency ceiling.
  BEGIN
    UPDATE public.asva_ai_budget_v1 SET active = 4 WHERE id = 'control';
    RAISE EXCEPTION 'active counter unexpectedly accepted a value above three';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  RAISE NOTICE 'ASVA AI budget PostgreSQL integration: PASS';
END
$ai_budget_test$;

RESET request.jwt.claims;
