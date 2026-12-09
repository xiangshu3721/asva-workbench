-- ASVA V1.5: one customer-level AI assessment consent for consultation only.
-- This does not rewrite historical binding.customer_consent values.

BEGIN;

CREATE TABLE IF NOT EXISTS public.asva_assessment_customer_ai_consents (
  customer_id text PRIMARY KEY,
  purpose text NOT NULL DEFAULT 'CUSTOMER_UNDERSTANDING_CONSULTATION'
    CHECK (purpose = 'CUSTOMER_UNDERSTANDING_CONSULTATION'),
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'REVOKED')),
  consent_record text NOT NULL DEFAULT '',
  granted_by text NOT NULL DEFAULT '',
  granted_at timestamptz,
  revoked_by text NOT NULL DEFAULT '',
  revoked_at timestamptz,
  revoke_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS public.asva_assessment_customer_ai_consent_events (
  id bigserial PRIMARY KEY,
  customer_id text NOT NULL,
  purpose text NOT NULL DEFAULT 'CUSTOMER_UNDERSTANDING_CONSULTATION'
    CHECK (purpose = 'CUSTOMER_UNDERSTANDING_CONSULTATION'),
  event_type text NOT NULL CHECK (event_type IN ('CUSTOMER_CONSENT_GRANTED', 'CUSTOMER_CONSENT_REVOKED')),
  actor_id text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS asva_assessment_customer_ai_consent_events_customer_idx
  ON public.asva_assessment_customer_ai_consent_events (customer_id, created_at DESC);

REVOKE ALL ON TABLE public.asva_assessment_customer_ai_consents FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.asva_assessment_customer_ai_consents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asva_assessment_customer_ai_consents_service_policy ON public.asva_assessment_customer_ai_consents;
CREATE POLICY asva_assessment_customer_ai_consents_service_policy
  ON public.asva_assessment_customer_ai_consents
  FOR ALL TO service_role USING (false) WITH CHECK (false);

REVOKE ALL ON TABLE public.asva_assessment_customer_ai_consent_events FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.asva_assessment_customer_ai_consent_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asva_assessment_customer_ai_consent_events_service_policy ON public.asva_assessment_customer_ai_consent_events;
CREATE POLICY asva_assessment_customer_ai_consent_events_service_policy
  ON public.asva_assessment_customer_ai_consent_events
  FOR ALL TO service_role USING (false) WITH CHECK (false);

CREATE OR REPLACE FUNCTION public.asva_assessment_guard_v15(request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  p_action text := COALESCE(request->>'action', '');
  p_customer_id text := NULLIF(request->>'customerId', '');
  p_purpose text := COALESCE(NULLIF(request->>'purpose', ''), 'CUSTOMER_UNDERSTANDING_CONSULTATION');
  p_now timestamptz := COALESCE(NULLIF(request->>'now', '')::timestamptz, clock_timestamp());
  p_consent_record text := LEFT(COALESCE(request->>'consentRecord', ''), 500);
  p_reason text := LEFT(COALESCE(request->>'reason', ''), 500);
  p_actor_id text := LEFT(COALESCE(request->>'actorId', ''), 160);
  v_consent jsonb;
  v_base jsonb;
  v_binding_customer_id text;
  v_bindings jsonb := '[]'::jsonb;
  v_item jsonb;
  v_report_revoked boolean;
  v_latest_event text;
BEGIN
  IF p_action NOT IN ('grant_customer_consent', 'revoke_customer_consent', 'get') THEN
    RETURN public.asva_assessment_guard(request);
  END IF;

  IF p_purpose <> 'CUSTOMER_UNDERSTANDING_CONSULTATION' THEN
    RETURN jsonb_build_object('error', jsonb_build_object('code', 'ASSESSMENT_CONSENT_PURPOSE_INVALID', 'message', '测评授权用途无效', 'status', 400));
  END IF;

  IF p_action = 'grant_customer_consent' THEN
    IF p_customer_id IS NULL OR p_consent_record = '' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_CONSENT_RECORD_REQUIRED', 'message', '必须记录客户明确授权的依据', 'status', 400));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.asva_assessment_bindings WHERE customer_id = p_customer_id AND status = 'ACTIVE') THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'ASSESSMENT_BINDING_NOT_FOUND', 'message', '客户没有可授权的有效测评', 'status', 404));
    END IF;
    INSERT INTO public.asva_assessment_customer_ai_consents (customer_id, purpose, status, consent_record, granted_by, granted_at, revoked_by, revoked_at, revoke_reason, updated_at)
    VALUES (p_customer_id, p_purpose, 'ACTIVE', p_consent_record, p_actor_id, p_now, '', NULL, '', p_now)
    ON CONFLICT (customer_id) DO UPDATE SET purpose = EXCLUDED.purpose, status = 'ACTIVE', consent_record = EXCLUDED.consent_record, granted_by = EXCLUDED.granted_by, granted_at = EXCLUDED.granted_at, revoked_by = '', revoked_at = NULL, revoke_reason = '', updated_at = EXCLUDED.updated_at;
    INSERT INTO public.asva_assessment_customer_ai_consent_events (customer_id, purpose, event_type, actor_id, detail, created_at)
    VALUES (p_customer_id, p_purpose, 'CUSTOMER_CONSENT_GRANTED', p_actor_id, jsonb_build_object('consentRecord', p_consent_record), p_now);
    RETURN jsonb_build_object('ok', true, 'customerId', p_customer_id, 'purpose', p_purpose, 'status', 'ACTIVE');
  END IF;

  IF p_action = 'revoke_customer_consent' THEN
    IF p_customer_id IS NULL OR p_reason = '' THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_CONSENT_REVOKE_REASON_REQUIRED', 'message', '撤销原因不能为空', 'status', 400));
    END IF;
    UPDATE public.asva_assessment_customer_ai_consents
      SET status = 'REVOKED', revoked_by = p_actor_id, revoked_at = p_now, revoke_reason = p_reason, updated_at = p_now
      WHERE customer_id = p_customer_id AND purpose = p_purpose;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_CONSENT_NOT_FOUND', 'message', '客户级测评授权不存在', 'status', 404));
    END IF;
    INSERT INTO public.asva_assessment_customer_ai_consent_events (customer_id, purpose, event_type, actor_id, detail, created_at)
    VALUES (p_customer_id, p_purpose, 'CUSTOMER_CONSENT_REVOKED', p_actor_id, jsonb_build_object('reason', p_reason), p_now);
    RETURN jsonb_build_object('ok', true, 'customerId', p_customer_id, 'purpose', p_purpose, 'status', 'REVOKED');
  END IF;

  v_base := public.asva_assessment_guard(request);
  IF v_base ? 'error' THEN RETURN v_base; END IF;
  v_binding_customer_id := COALESCE(p_customer_id, v_base->'binding'->>'customerId');
  SELECT jsonb_build_object(
    'purpose', c.purpose,
    'status', c.status,
    'consentRecord', c.consent_record,
    'grantedBy', c.granted_by,
    'grantedAt', c.granted_at,
    'revokedBy', c.revoked_by,
    'revokedAt', c.revoked_at,
    'revokeReason', c.revoke_reason
  ) INTO v_consent
  FROM public.asva_assessment_customer_ai_consents c
  WHERE c.customer_id = v_binding_customer_id AND c.purpose = p_purpose;

  IF v_base ? 'binding' AND jsonb_typeof(v_base->'binding') = 'object' THEN
    v_item := v_base->'binding';
    SELECT e.event_type INTO v_latest_event FROM public.asva_assessment_events e WHERE e.binding_id = v_item->>'id' AND e.event_type IN ('CONSENT_GRANTED', 'CONSENT_REVOKED') ORDER BY e.created_at DESC, e.id DESC LIMIT 1;
    v_report_revoked := v_latest_event = 'CONSENT_REVOKED' AND COALESCE((v_item->>'customerConsent')::boolean, false) = false;
    v_base := jsonb_set(v_base, '{binding}', v_item || jsonb_build_object('customerAiConsent', v_consent, 'reportConsentRevoked', v_report_revoked), true);
  END IF;
  IF v_base ? 'bindings' AND jsonb_typeof(v_base->'bindings') = 'array' THEN
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_base->'bindings') LOOP
      SELECT e.event_type INTO v_latest_event FROM public.asva_assessment_events e WHERE e.binding_id = v_item->>'id' AND e.event_type IN ('CONSENT_GRANTED', 'CONSENT_REVOKED') ORDER BY e.created_at DESC, e.id DESC LIMIT 1;
      v_report_revoked := v_latest_event = 'CONSENT_REVOKED' AND COALESCE((v_item->>'customerConsent')::boolean, false) = false;
      v_bindings := v_bindings || jsonb_build_array(v_item || jsonb_build_object('customerAiConsent', v_consent, 'reportConsentRevoked', v_report_revoked));
    END LOOP;
    v_base := jsonb_set(v_base, '{bindings}', v_bindings, true);
  END IF;
  RETURN v_base || jsonb_build_object('customerAiConsent', v_consent);
END;
$$;

GRANT EXECUTE ON FUNCTION public.asva_assessment_guard_v15(jsonb) TO service_role;

COMMIT;
