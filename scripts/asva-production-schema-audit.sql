-- Read-only production migration evidence. This query reads PostgreSQL catalogs only;
-- it never reads customer rows or configuration values.
SELECT jsonb_build_object(
  'relations', COALESCE((
    SELECT jsonb_object_agg(c.relname, true ORDER BY c.relname)
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm')
      AND c.relname LIKE 'asva_%'
  ), '{}'::jsonb),
  'columns', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'table', table_name,
      'column', column_name,
      'type', data_type,
      'nullable', is_nullable
    ) ORDER BY table_name, ordinal_position)
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name LIKE 'asva_%'
  ), '[]'::jsonb),
  'indexes', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'table', tablename,
      'name', indexname,
      'definition', indexdef
    ) ORDER BY tablename, indexname)
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename LIKE 'asva_%'
  ), '[]'::jsonb),
  'functions', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', p.proname,
      'args', pg_get_function_identity_arguments(p.oid),
      'signature', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
      'returns', pg_get_function_result(p.oid),
      'securityDefiner', p.prosecdef,
      'language', l.lanname,
      'markers', jsonb_build_object(
        'has_ai_budget_monitoring', strpos(pg_get_functiondef(p.oid), 'daily_stats') > 0
          AND strpos(pg_get_functiondef(p.oid), 'estimatedCostUsd') > 0,
        'has_ai_budget_queue', strpos(pg_get_functiondef(p.oid), 'recover_expired') > 0,
        'has_assessment_share_url', strpos(pg_get_functiondef(p.oid), 'encrypted_share_url') > 0
          OR strpos(pg_get_functiondef(p.oid), 'get_share_url') > 0,
        'has_assessment_encryption_config', strpos(pg_get_functiondef(p.oid), 'asva_config') > 0,
        'has_assessment_snapshot_list', strpos(pg_get_functiondef(p.oid), 'hasEncryptedShareUrl') > 0,
        'has_assessment_repair_preview', strpos(pg_get_functiondef(p.oid), 'repair_preview') > 0,
        'has_assessment_v141', strpos(pg_get_functiondef(p.oid), 'v1.4.1') > 0,
        'has_assessment_v142', strpos(pg_get_functiondef(p.oid), 'v1.4.2') > 0,
        'has_identity_operation', strpos(pg_get_functiondef(p.oid), 'asva_customer_identity_operation_v1') > 0
      )
    ) ORDER BY p.proname, pg_get_function_identity_arguments(p.oid))
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_language AS l ON l.oid = p.prolang
    WHERE n.nspname = 'public'
      AND p.proname LIKE 'asva_%'
  ), '[]'::jsonb)
) AS asva_production_schema_audit;
