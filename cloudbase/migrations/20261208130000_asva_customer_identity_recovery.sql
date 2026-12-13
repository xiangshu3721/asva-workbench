-- D2.1 identity reservation recovery and contact-update transitions.
-- This migration is intentionally not executed as part of the D2.1 patch.

BEGIN;

CREATE TABLE IF NOT EXISTS public.asva_customer_identity_operation_v1 (
  operation_id text PRIMARY KEY,
  customer_id text NOT NULL,
  actor_id text NOT NULL,
  identity_keys jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('RESERVED', 'COMMITTED', 'RELEASED', 'UNKNOWN', 'REJECTED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz
);

REVOKE ALL ON TABLE public.asva_customer_identity_operation_v1 FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.asva_customer_identity_operation_v1 ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS asva_customer_identity_operation_service_policy ON public.asva_customer_identity_operation_v1;
CREATE POLICY asva_customer_identity_operation_service_policy
  ON public.asva_customer_identity_operation_v1
  FOR ALL TO service_role
  USING (false)
  WITH CHECK (false);

CREATE OR REPLACE FUNCTION public.asva_customer_identity_guard(request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  action_name text := request->>'action';
  requested_table text := NULLIF(request->>'table', '');
  requested_operation_id text := NULLIF(request->>'operationId', '');
  requested_customer_id text := NULLIF(request->>'customerId', '');
  requested_actor_id text := NULLIF(request->>'actorId', '');
  requested_now timestamptz := COALESCE(NULLIF(request->>'now', '')::timestamptz, clock_timestamp());
  requested_keys jsonb := COALESCE(request->'keys', '[]'::jsonb);
  retain_keys jsonb := COALESCE(request->'retainKeys', '[]'::jsonb);
  conflicts jsonb := '[]'::jsonb;
  conflict_customer_count integer;
  committed_count integer;
  own_count integer;
  operation_exists boolean := false;
  operation_customer_id text;
  operation_actor_id text;
  operation_keys jsonb;
  operation_status text;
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
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CUSTOMER_IDENTITY_RPC_ROLE_DENIED';
  END IF;
  IF requested_table IS NOT NULL AND requested_table <> 'asva_customer_identity_v1' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CUSTOMER_IDENTITY_TABLE_INVALID';
  END IF;
  IF action_name IS NULL OR action_name NOT IN ('claim', 'status', 'commit', 'release') THEN
    RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_ACTION_INVALID', 'message', '客户联系方式操作无效。', 'status', 400));
  END IF;

  IF action_name IN ('claim', 'status', 'commit', 'release')
     AND (requested_operation_id IS NULL OR requested_customer_id IS NULL) THEN
    RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_ARGUMENT_INVALID', 'message', '客户联系方式操作参数无效。', 'status', 400));
  END IF;

  IF action_name = 'claim' THEN
    IF requested_actor_id IS NULL OR jsonb_typeof(requested_keys) <> 'array' OR jsonb_array_length(requested_keys) < 1 THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_CLAIM_INVALID', 'message', '客户联系方式占用参数无效。', 'status', 400));
    END IF;

    SELECT true, operation.customer_id, operation.actor_id, operation.identity_keys, operation.status
      INTO operation_exists, operation_customer_id, operation_actor_id, operation_keys, operation_status
      FROM public.asva_customer_identity_operation_v1 AS operation
     WHERE operation.operation_id = requested_operation_id;
    operation_exists := FOUND;
    IF operation_exists THEN
      IF operation_customer_id <> requested_customer_id OR operation_actor_id <> requested_actor_id
         OR NOT (operation_keys @> requested_keys AND requested_keys @> operation_keys) THEN
        RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
      END IF;
      IF operation_status = 'COMMITTED' THEN
        RETURN jsonb_build_object('status', 'IDEMPOTENT', 'reservationStatus', 'COMMITTED');
      END IF;
      UPDATE public.asva_customer_identity_operation_v1
         SET status = 'RESERVED', updated_at = requested_now, released_at = NULL
       WHERE operation_id = requested_operation_id;
    ELSE
      INSERT INTO public.asva_customer_identity_operation_v1 (operation_id, customer_id, actor_id, identity_keys, status, created_at, updated_at)
      VALUES (requested_operation_id, requested_customer_id, requested_actor_id, requested_keys, 'RESERVED', requested_now, requested_now);
    END IF;

    IF EXISTS (SELECT 1 FROM public.asva_customer_identity_v1 AS existing WHERE existing.operation_id = requested_operation_id) THEN
      IF EXISTS (
        SELECT 1 FROM public.asva_customer_identity_v1 AS existing
        WHERE existing.operation_id = requested_operation_id
          AND (existing.customer_id <> requested_customer_id OR existing.actor_id <> requested_actor_id)
      ) OR EXISTS (
        SELECT 1
        FROM public.asva_customer_identity_v1 AS existing
        WHERE existing.operation_id = requested_operation_id
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(requested_keys) AS requested(type text, hash text)
            WHERE requested.type = existing.identity_type AND requested.hash = existing.identity_hash
          )
      ) OR EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(requested_keys) AS requested(type text, hash text)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.asva_customer_identity_v1 AS existing
          WHERE (existing.operation_id = requested_operation_id
             OR (existing.customer_id = requested_customer_id AND existing.status = 'COMMITTED'))
            AND existing.identity_type = requested.type
            AND existing.identity_hash = requested.hash
        )
      ) THEN
        RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
      END IF;

      SELECT count(*) INTO own_count
      FROM public.asva_customer_identity_v1 AS existing
      WHERE existing.operation_id = requested_operation_id;
      SELECT count(*) FILTER (WHERE existing.status = 'COMMITTED') INTO committed_count
      FROM public.asva_customer_identity_v1 AS existing
      WHERE existing.operation_id = requested_operation_id;
      RETURN jsonb_build_object(
        'status', 'IDEMPOTENT',
        'reservationStatus', CASE WHEN committed_count = own_count THEN 'COMMITTED' ELSE 'RESERVED' END
      );
    END IF;

    INSERT INTO public.asva_customer_identity_v1 (identity_type, identity_hash, operation_id, customer_id, actor_id, status, created_at, updated_at)
    SELECT requested.type, requested.hash, requested_operation_id, requested_customer_id, requested_actor_id, 'RESERVED', requested_now, requested_now
    FROM jsonb_to_recordset(requested_keys) AS requested(type text, hash text)
    WHERE requested.type IN ('phone', 'wechat') AND NULLIF(requested.hash, '') IS NOT NULL
    ON CONFLICT (identity_type, identity_hash) DO NOTHING;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('type', existing.identity_type, 'customerId', existing.customer_id)), '[]'::jsonb)
      INTO conflicts
    FROM public.asva_customer_identity_v1 AS existing
    JOIN jsonb_to_recordset(requested_keys) AS requested(type text, hash text)
      ON requested.type = existing.identity_type AND requested.hash = existing.identity_hash
    WHERE existing.customer_id <> requested_customer_id
       OR (existing.customer_id = requested_customer_id AND existing.status = 'RESERVED' AND existing.operation_id <> requested_operation_id);

    IF jsonb_array_length(conflicts) > 0 THEN
      SELECT count(DISTINCT item->>'customerId') INTO conflict_customer_count FROM jsonb_array_elements(conflicts) AS item;
      DELETE FROM public.asva_customer_identity_v1 AS own
       WHERE own.operation_id = requested_operation_id
         AND own.customer_id = requested_customer_id
         AND own.actor_id = requested_actor_id
         AND own.status = 'RESERVED';
      UPDATE public.asva_customer_identity_operation_v1
         SET status = 'REJECTED', updated_at = requested_now
       WHERE operation_id = requested_operation_id;
      RETURN jsonb_build_object('status', CASE WHEN conflict_customer_count > 1 THEN 'CONFLICT' ELSE 'DUPLICATE' END, 'matches', conflicts);
    END IF;
    UPDATE public.asva_customer_identity_operation_v1
       SET status = 'RESERVED', updated_at = requested_now
     WHERE operation_id = requested_operation_id;
    RETURN jsonb_build_object('status', 'CLAIMED');
  ELSIF action_name = 'status' THEN
    IF requested_actor_id IS NULL THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_STATUS_INVALID', 'message', '客户联系方式状态查询参数无效。', 'status', 400));
    END IF;
    SELECT true, operation.customer_id, operation.actor_id, operation.identity_keys, operation.status
      INTO operation_exists, operation_customer_id, operation_actor_id, operation_keys, operation_status
      FROM public.asva_customer_identity_operation_v1 AS operation
     WHERE operation.operation_id = requested_operation_id;
    operation_exists := FOUND;
    IF operation_exists AND (operation_customer_id <> requested_customer_id OR operation_actor_id <> requested_actor_id) THEN
      RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
    END IF;
    IF operation_exists AND NOT (operation_keys @> requested_keys OR requested_keys = '[]'::jsonb) THEN
      RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
    END IF;
    SELECT count(*) INTO own_count
      FROM public.asva_customer_identity_v1 AS own
     WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id;
    IF NOT operation_exists AND own_count = 0 THEN
      RETURN jsonb_build_object('status', 'NOT_FOUND');
    END IF;
    SELECT count(*) FILTER (WHERE own.status = 'COMMITTED') INTO committed_count
      FROM public.asva_customer_identity_v1 AS own
     WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id;
    RETURN jsonb_build_object(
      'status', 'FOUND',
      'reservationStatus', COALESCE(operation_status, CASE WHEN committed_count = own_count THEN 'COMMITTED' ELSE 'RESERVED' END),
      'operationStatus', COALESCE(operation_status, CASE WHEN committed_count = own_count THEN 'COMMITTED' ELSE 'RESERVED' END),
      'createdAt', COALESCE((SELECT operation.created_at FROM public.asva_customer_identity_operation_v1 AS operation WHERE operation.operation_id = requested_operation_id), (SELECT min(own.created_at) FROM public.asva_customer_identity_v1 AS own WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id)),
      'updatedAt', COALESCE((SELECT operation.updated_at FROM public.asva_customer_identity_operation_v1 AS operation WHERE operation.operation_id = requested_operation_id), (SELECT max(own.updated_at) FROM public.asva_customer_identity_v1 AS own WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id)),
      'expiresAt', (COALESCE((SELECT operation.created_at FROM public.asva_customer_identity_operation_v1 AS operation WHERE operation.operation_id = requested_operation_id), (SELECT min(own.created_at) FROM public.asva_customer_identity_v1 AS own WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id)) + interval '5 minutes'),
      'operationKeys', COALESCE(operation_keys, (SELECT COALESCE(jsonb_agg(jsonb_build_object('type', own.identity_type, 'hash', own.identity_hash)), '[]'::jsonb) FROM public.asva_customer_identity_v1 AS own WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id)),
      'committedCustomerKeys', (SELECT COALESCE(jsonb_agg(jsonb_build_object('type', current_identity.identity_type, 'hash', current_identity.identity_hash)), '[]'::jsonb)
                                  FROM public.asva_customer_identity_v1 AS current_identity
                                 WHERE current_identity.customer_id = requested_customer_id AND current_identity.status = 'COMMITTED')
    );
  ELSIF action_name = 'commit' THEN
    IF requested_actor_id IS NULL THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_COMMIT_INVALID', 'message', '客户联系方式提交参数无效。', 'status', 400));
    END IF;
    SELECT true, operation.customer_id, operation.actor_id, operation.identity_keys, operation.status
      INTO operation_exists, operation_customer_id, operation_actor_id, operation_keys, operation_status
      FROM public.asva_customer_identity_operation_v1 AS operation
     WHERE operation.operation_id = requested_operation_id;
    operation_exists := FOUND;
    IF operation_exists AND (
      operation_customer_id <> requested_customer_id
      OR operation_actor_id <> requested_actor_id
      OR (jsonb_array_length(requested_keys) > 0 AND NOT (operation_keys @> requested_keys AND requested_keys @> operation_keys))
    ) THEN
      RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.asva_customer_identity_v1 AS existing
      WHERE existing.operation_id = requested_operation_id
        AND (existing.customer_id <> requested_customer_id OR existing.actor_id <> requested_actor_id)
    ) THEN
      RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
    END IF;
    SELECT count(*) INTO own_count
      FROM public.asva_customer_identity_v1 AS own
     WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id;
    IF own_count = 0 THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_COMMIT_UNKNOWN', 'message', '客户联系方式提交状态无法确认。', 'status', 503));
    END IF;
    UPDATE public.asva_customer_identity_v1 AS own
       SET status = 'COMMITTED', committed_at = COALESCE(own.committed_at, requested_now), updated_at = requested_now
     WHERE own.operation_id = requested_operation_id AND own.customer_id = requested_customer_id AND own.actor_id = requested_actor_id;

    IF COALESCE((request->>'releaseCustomerContacts')::boolean, false) THEN
      IF jsonb_typeof(retain_keys) <> 'array' OR jsonb_array_length(retain_keys) < 1 THEN
        RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_RETAIN_KEYS_INVALID', 'message', '客户联系方式保留集合无效。', 'status', 400));
      END IF;
      DELETE FROM public.asva_customer_identity_v1 AS old
       WHERE old.customer_id = requested_customer_id
         AND old.status = 'COMMITTED'
         AND NOT EXISTS (
           SELECT 1 FROM jsonb_to_recordset(retain_keys) AS retained(type text, hash text)
           WHERE retained.type = old.identity_type AND retained.hash = old.identity_hash
         );
    END IF;
    IF operation_exists THEN
      UPDATE public.asva_customer_identity_operation_v1
         SET status = 'COMMITTED', updated_at = requested_now
       WHERE operation_id = requested_operation_id;
    END IF;
    RETURN jsonb_build_object('status', 'COMMITTED');
  ELSIF action_name = 'release' THEN
    IF requested_actor_id IS NULL THEN
      RETURN jsonb_build_object('error', jsonb_build_object('code', 'CUSTOMER_IDENTITY_RELEASE_INVALID', 'message', '客户联系方式释放参数无效。', 'status', 400));
    END IF;
    SELECT true, operation.customer_id, operation.actor_id, operation.identity_keys, operation.status
      INTO operation_exists, operation_customer_id, operation_actor_id, operation_keys, operation_status
      FROM public.asva_customer_identity_operation_v1 AS operation
     WHERE operation.operation_id = requested_operation_id;
    operation_exists := FOUND;
    IF operation_exists AND (operation_customer_id <> requested_customer_id OR operation_actor_id <> requested_actor_id) THEN
      RETURN jsonb_build_object('status', 'OPERATION_CONFLICT');
    END IF;
    IF operation_exists AND operation_status = 'COMMITTED' THEN
      RETURN jsonb_build_object('status', 'RELEASED');
    END IF;
    DELETE FROM public.asva_customer_identity_v1 AS own
     WHERE own.operation_id = requested_operation_id
       AND own.customer_id = requested_customer_id
       AND own.actor_id = requested_actor_id
       AND own.status = 'RESERVED'
       AND (COALESCE((request->>'reclaimExpired')::boolean, false) = false OR (COALESCE((request->>'verifiedAbsent')::boolean, false) = true AND own.created_at <= requested_now - interval '5 minutes'))
       AND (jsonb_typeof(requested_keys) <> 'array' OR jsonb_array_length(requested_keys) = 0 OR EXISTS (
         SELECT 1 FROM jsonb_to_recordset(requested_keys) AS requested(type text, hash text)
         WHERE requested.type = own.identity_type AND requested.hash = own.identity_hash
       ));
    IF operation_exists THEN
      UPDATE public.asva_customer_identity_operation_v1
         SET status = 'RELEASED', released_at = requested_now, updated_at = requested_now
       WHERE operation_id = requested_operation_id;
    END IF;
    RETURN jsonb_build_object('status', 'RELEASED');
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.asva_customer_identity_guard(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asva_customer_identity_guard(jsonb) TO service_role;

COMMIT;
