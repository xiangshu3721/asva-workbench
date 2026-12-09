-- V1.4.2: invalidate only old assessment presentation summaries.
-- RPC list reads only the customer's needed snapshot and repair_preview writes
-- one hash-matching safe summary; no raw report, binding, URL, or history is changed.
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

  v_old_count :=
    ((length(v_definition) - length(replace(v_definition, '''v1.4.1''', ''))) / length('''v1.4.1''')) +
    ((length(v_definition) - length(replace(v_definition, '''v1.4''', ''))) / length('''v1.4'''));
  IF v_old_count < 3 THEN
    RAISE EXCEPTION 'Unexpected ASVA assessment RPC version markers: %', v_old_count;
  END IF;

  v_definition := replace(v_definition, '''v1.4.1''', '''v1.4.2''');
  v_definition := replace(v_definition, '''v1.4''', '''v1.4.2''');
  EXECUTE v_definition;
END;
$$;

COMMIT;
