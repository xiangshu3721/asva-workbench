-- V1.4.1: change the safe assessment preview cache marker so existing v1.4
-- previews are conditionally re-read and repaired from their immutable snapshot.
-- No bindings, snapshots, report URLs, links, or history rows are modified.
BEGIN;

DO $$
DECLARE
  v_definition text;
  v_old_count integer;
BEGIN
  SELECT pg_get_functiondef('public.asva_assessment_guard(jsonb)'::regprocedure)
    INTO v_definition;
  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'ASVA assessment guard function is missing';
  END IF;

  v_old_count := (length(v_definition) - length(replace(v_definition, '''v1.4''', ''))) / length('''v1.4''');
  IF v_old_count < 3 THEN
    RAISE EXCEPTION 'Unexpected V1.4 RPC definition: expected version checks, found %', v_old_count;
  END IF;

  v_definition := replace(v_definition, '''v1.4''', '''v1.4.1''');
  EXECUTE v_definition;
END;
$$;

COMMIT;
