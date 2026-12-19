// D-SET V2.1 Phase E: retention policies, legal holds, protected purge
// evidence and the durable Data Management pipeline.
//
// The running API never holds owner credentials (render.yaml). Deleting
// protected history therefore happens only inside two SECURITY DEFINER
// functions that enforce the rules in the database, where the API cannot
// change them:
//   dset_operation_plan(kind, scope)  – exact scope, file count and blockers
//   dset_operation_execute(id)        – re-plans; refuses if the scope changed
//     since preview, if it is older than 30 minutes, without a verified full
//     backup from the last 24 hours, without the requester's authority, or
//     with any legal hold / retention blocker; then deletes in foreign-key
//     order, records owner-only purge evidence and the storage keys to remove.
// Only public-schema tables named below are ever touched (Permit and other
// schemas are excluded by construction). Users with the CEO role and the
// archive service identity are never deleted. Storage files are deleted by
// the application AFTER the database commit (resumable per item), so a
// failure can leave an orphan file but never a record pointing at a
// missing file.
export const shorthands = undefined;

const ARR = (list) => `ARRAY[${list.map((t) => `'${t}'`).join(",")}]::text[]`;

const PROCUREMENT = ["carry_forward_allocations", "material_receipt_lines", "material_receipts", "delivery_challan_lines", "delivery_challans",
  "procurement_documents", "ipo_purchase_events", "ipo_lines", "procurement_audit_log", "ipos", "material_demand_line_dispositions",
  "material_demand_pricing_lines", "material_demand_approvals", "material_demand_pricing", "material_demand_audit_log", "material_demand_lines",
  "material_demands", "material_demand_number_counters", "document_number_counters"];
const GATE_PASS = ["gate_pass_audit_log", "gate_pass_items", "gate_passes", "gate_pass_files", "gate_pass_number_counters"];
const FLEET = ["vehicles", "drivers"];
const CATALOG = ["department_material_catalog", "company_items"];
const ATTENDANCE = ["attendance_events", "attendance_amendments", "attendance_correction_attachments", "attendance_correction_requests",
  "attendance_records", "attendance_sessions", "attendance_eligibility"];
const LEAVE_ROTATION = ["entitlement_allocations", "entitlement_lots", "entitlement_adjustments", "rotation_enrollments", "module_event_cursors",
  "leave_request_attachments", "leave_request_messages", "employee_rotation_ledger", "leave_requests"];
const ACTIVITY = ["notification_reads", "notification_outbox", "job_runs", "report_exports", "announcements"];
const WORKFORCE = ["employee_compensation_records", "governance_audit_log", "employee_contracts", "employee_document_requests", "employee_documents",
  "employee_personal_details", "employee_profile_photos", "employee_custom_field_values", "employee_emergency_contacts",
  "employee_business_history", "temporary_assignments", "employment_assignments", "employees", "employee_contract_number_counters"];
const BUSINESS = ["recycle_bin_items", ...PROCUREMENT.slice(0, 1), ...PROCUREMENT.slice(1), ...GATE_PASS, ...FLEET, ...CATALOG, ...ATTENDANCE,
  ...LEAVE_ROTATION, "dashboard_preferences", ...WORKFORCE, ...ACTIVITY];
const ACCOUNTS = ["it_authority_requests", "password_recovery_tokens", "notification_preferences", "push_subscriptions",
  "report_saved_configs", "scheduler_nonces", "user_permission_bundle_assignments", "user_permission_overrides"];
const FULL = [...BUSINESS, ...ACCOUNTS];
const MODULES = { gate_pass: GATE_PASS, fleet: FLEET, procurement: PROCUREMENT, catalog: CATALOG, attendance: ATTENDANCE, leave_rotation: LEAVE_ROTATION, activity: ACTIVITY };
const RETENTION_TYPES = {
  EMPLOYEE_DOCUMENT: ["employee_documents", "uploaded_at"], EMPLOYEE_CONTRACT: ["employee_contracts", "created_at"],
  EMPLOYEE_RECORD: ["employees", "created_at"], ATTENDANCE: ["attendance_records", "attendance_date"], LEAVE: ["leave_requests", "created_at"],
  GATE_PASS: ["gate_passes", "created_at"], PROCUREMENT: ["ipos", "created_at"], GOVERNANCE_AUDIT: ["governance_audit_log", "created_at"],
};

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE retention_policies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      record_type varchar(40) NOT NULL UNIQUE CHECK (record_type IN (${Object.keys(RETENTION_TYPES).map((t) => `'${t}'`).join(",")})),
      retention_months integer NOT NULL CHECK (retention_months BETWEEN 1 AND 1200),
      basis varchar(500) NOT NULL CHECK (length(btrim(basis)) >= 5),
      approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      approved_by_name varchar(150) NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_holds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      scope_type varchar(20) NOT NULL CHECK (scope_type IN ('EMPLOYEE','RECORD_TYPE')),
      employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
      employee_label varchar(200),
      record_type varchar(40) CHECK (record_type IN (${Object.keys(RETENTION_TYPES).map((t) => `'${t}'`).join(",")})),
      reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 5),
      placed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      placed_by_name varchar(150) NOT NULL,
      placed_at timestamptz NOT NULL DEFAULT now(),
      released_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      released_by_name varchar(150),
      released_at timestamptz,
      release_reason varchar(500),
      CONSTRAINT legal_holds_scope CHECK ((scope_type = 'EMPLOYEE' AND record_type IS NULL AND employee_label IS NOT NULL)
                                          OR (scope_type = 'RECORD_TYPE' AND record_type IS NOT NULL AND employee_id IS NULL)),
      CONSTRAINT legal_holds_release CHECK ((released_at IS NULL) = (released_by_name IS NULL))
    );
    CREATE INDEX legal_holds_active ON legal_holds (scope_type) WHERE released_at IS NULL;

    -- Owner-only and append-only: written by the executor, never by the API.
    CREATE TABLE purge_evidence (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      operation_id uuid NOT NULL,
      operation_kind varchar(30) NOT NULL,
      entity_type varchar(60) NOT NULL,
      entity_id text NOT NULL,
      row_count integer NOT NULL CHECK (row_count >= 0),
      content_digest varchar(64) NOT NULL,
      retention_policy_id uuid,
      actor_user_id uuid NOT NULL,
      actor_name varchar(150) NOT NULL,
      purged_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE FUNCTION purge_evidence_append_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN RAISE EXCEPTION 'purge_evidence is append-only'; END $fn$;
    REVOKE EXECUTE ON FUNCTION purge_evidence_append_only() FROM PUBLIC;
    CREATE TRIGGER purge_evidence_append_only BEFORE UPDATE OR DELETE ON purge_evidence FOR EACH ROW EXECUTE FUNCTION purge_evidence_append_only();

    CREATE TABLE data_operations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind varchar(30) NOT NULL CHECK (kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP','ACCOUNT_CLEANUP','MODULE_RESET','BUSINESS_RESET','FULL_RESET')),
      scope jsonb NOT NULL DEFAULT '{}'::jsonb,
      plan jsonb NOT NULL,
      plan_hash varchar(64) NOT NULL CHECK (plan_hash ~ '^[0-9a-f]{64}$'),
      status varchar(20) NOT NULL DEFAULT 'PREVIEWED' CHECK (status IN ('PREVIEWED','DB_COMMITTED','COMPLETED','FAILED','CANCELLED')),
      idempotency_key varchar(80) NOT NULL UNIQUE,
      requested_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      requested_by_name varchar(150) NOT NULL,
      result jsonb,
      error varchar(1000),
      created_at timestamptz NOT NULL DEFAULT now(),
      executed_at timestamptz,
      completed_at timestamptz
    );
    CREATE INDEX data_operations_recent ON data_operations (created_at DESC);
    CREATE TABLE data_operation_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      operation_id uuid NOT NULL REFERENCES data_operations(id) ON DELETE RESTRICT,
      storage_key text NOT NULL,
      status varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DELETED','MISSING','FAILED')),
      attempts integer NOT NULL DEFAULT 0,
      last_error varchar(500),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (operation_id, storage_key)
    );
    ALTER TABLE public.retention_policies ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.legal_holds ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.purge_evidence ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.data_operations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.data_operation_items ENABLE ROW LEVEL SECURITY;

    -- Effective permission check in SQL (same rule as the API: role, windowed
    -- GRANT or windowed bundle, minus DENY), for the executor's authority test.
    CREATE FUNCTION dset_has_permission(p_user uuid, p_code text) RETURNS boolean
      LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $fn$
      SELECT EXISTS (
        SELECT 1 FROM users u JOIN permissions p ON p.code = p_code
         WHERE u.id = p_user AND u.is_active
           AND (EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission_id = p.id)
             OR EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission_id = p.id AND o.effect = 'GRANT'
                          AND (o.starts_at IS NULL OR o.starts_at <= now()) AND (o.expires_at IS NULL OR o.expires_at > now()))
             OR EXISTS (SELECT 1 FROM user_permission_bundle_assignments a JOIN permission_bundles b ON b.id = a.bundle_id AND b.is_active
                          JOIN permission_bundle_permissions bp ON bp.bundle_id = b.id
                         WHERE a.user_id = u.id AND bp.permission_id = p.id
                           AND (a.starts_at IS NULL OR a.starts_at <= now()) AND (a.expires_at IS NULL OR a.expires_at > now())))
           AND NOT EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission_id = p.id AND o.effect = 'DENY'))
    $fn$;
    REVOKE EXECUTE ON FUNCTION dset_has_permission(uuid, text) FROM PUBLIC;

    CREATE FUNCTION dset_operation_tables(p_kind text, p_scope jsonb) RETURNS text[]
      LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
    BEGIN
      IF p_kind = 'MODULE_RESET' THEN
        RETURN CASE p_scope->>'module'
          ${Object.entries(MODULES).map(([key, list]) => `WHEN '${key}' THEN ${ARR(list)}`).join("\n          ")}
          ELSE NULL END;
      ELSIF p_kind = 'BUSINESS_RESET' THEN RETURN ${ARR(BUSINESS)};
      ELSIF p_kind = 'FULL_RESET' THEN RETURN ${ARR(FULL)};
      END IF;
      RETURN ARRAY[]::text[];
    END $fn$;
    REVOKE EXECUTE ON FUNCTION dset_operation_tables(text, jsonb) FROM PUBLIC;

    -- Rows each operation removes (WHERE clause per table; NULL = every row).
    -- A business reset keeps the account/administration audit and removes
    -- only audit rows about employees or contracts it deletes.
    CREATE FUNCTION dset_operation_filter(p_kind text, p_table text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT CASE WHEN p_kind = 'BUSINESS_RESET' AND p_table = 'governance_audit_log'
        THEN 'target_employee_id IS NOT NULL OR target_contract_id IS NOT NULL' END
    $fn$;
    REVOKE EXECUTE ON FUNCTION dset_operation_filter(text, text) FROM PUBLIC;

    CREATE FUNCTION dset_operation_plan(p_kind text, p_scope jsonb) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      tbls text[] := dset_operation_tables(p_kind, p_scope);
      t text; f text; n bigint; fk record; blockers text[] := ARRAY[]::text[]; tables jsonb := '[]'::jsonb;
      files bigint := 0; ids uuid[]; pol record; hold record; doc_policy record;
      storage_tables text[] := ARRAY['attendance_correction_attachments','employee_contracts','employee_documents','employee_profile_photos','gate_pass_files','leave_request_attachments','procurement_documents'];
      keep uuid[];
    BEGIN
      IF p_kind IN ('MODULE_RESET','BUSINESS_RESET','FULL_RESET') THEN
        IF tbls IS NULL THEN RAISE EXCEPTION 'unknown module' USING ERRCODE = '22023'; END IF;
        FOREACH t IN ARRAY tbls LOOP
          f := dset_operation_filter(p_kind, t);
          EXECUTE format('SELECT count(*) FROM public.%I%s', t, CASE WHEN f IS NULL THEN '' ELSE ' WHERE ' || f END) INTO n;
          tables := tables || jsonb_build_object('table', t, 'rows', n);
          IF t = ANY(storage_tables) THEN
            EXECUTE format('SELECT count(*) FROM public.%I WHERE storage_key IS NOT NULL', t) INTO n; files := files + n;
          END IF;
          -- Dependencies from outside the scope (SET NULL / SET DEFAULT are harmless).
          FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                     WHERE c.contype = 'f' AND c.confrelid = format('public.%I', t)::regclass AND c.confdeltype NOT IN ('n','d')
                       AND c.connamespace = 'public'::regnamespace AND NOT (c.conrelid::regclass::text = ANY(tbls)) LOOP
            IF fk.child = 'users' OR (p_kind = 'FULL_RESET' AND fk.child IN ('backup_runs','backup_uploads')) THEN CONTINUE; END IF;
            EXECUTE format('SELECT count(*) FROM public.%I WHERE %I IS NOT NULL', fk.child, fk.col) INTO n;
            IF n > 0 THEN blockers := blockers || format('%s %s record(s) still refer to %s; include or clear them first.', n, fk.child, t); END IF;
          END LOOP;
        END LOOP;
        IF p_kind = 'FULL_RESET' THEN
          keep := ARRAY(SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('CEO','ARCHIVE_SERVICE'));
          SELECT count(*) INTO n FROM users WHERE NOT (id = ANY(keep));
          tables := tables || jsonb_build_object('table', 'users', 'rows', n);
        END IF;
        FOR pol IN SELECT * FROM retention_policies WHERE is_active LOOP
          t := CASE pol.record_type ${Object.entries(RETENTION_TYPES).map(([k, [tb]]) => `WHEN '${k}' THEN '${tb}'`).join(" ")} END;
          f := CASE pol.record_type ${Object.entries(RETENTION_TYPES).map(([k, [, col]]) => `WHEN '${k}' THEN '${col}'`).join(" ")} END;
          IF t = ANY(tbls) THEN
            EXECUTE format('SELECT count(*) FROM public.%I WHERE %I > now() - make_interval(months => $1)%s', t, f,
              CASE WHEN dset_operation_filter(p_kind, t) IS NULL THEN '' ELSE ' AND (' || dset_operation_filter(p_kind, t) || ')' END)
              INTO n USING pol.retention_months;
            IF n > 0 THEN blockers := blockers || format('%s %s record(s) are inside the approved %s-month retention period.', n, pol.record_type, pol.retention_months); END IF;
          END IF;
        END LOOP;
        FOR hold IN SELECT * FROM legal_holds WHERE released_at IS NULL LOOP
          IF hold.scope_type = 'RECORD_TYPE' THEN
            t := CASE hold.record_type ${Object.entries(RETENTION_TYPES).map(([k, [tb]]) => `WHEN '${k}' THEN '${tb}'`).join(" ")} END;
            IF t = ANY(tbls) THEN blockers := blockers || format('A legal hold covers %s records.', hold.record_type); END IF;
          ELSE
            FOREACH t IN ARRAY tbls LOOP
              IF t = 'employees' THEN
                SELECT count(*) INTO n FROM employees WHERE id = hold.employee_id;
              ELSIF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t AND column_name = 'employee_id') THEN
                EXECUTE format('SELECT count(*) FROM public.%I WHERE employee_id = $1', t) INTO n USING hold.employee_id;
              ELSE n := 0; END IF;
              IF n > 0 THEN blockers := blockers || format('A legal hold covers %s (%s %s record(s)).', hold.employee_label, n, t); END IF;
            END LOOP;
          END IF;
        END LOOP;
      ELSIF p_kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP') THEN
        SELECT * INTO doc_policy FROM retention_policies WHERE record_type = 'EMPLOYEE_DOCUMENT' AND is_active;
        IF doc_policy IS NULL THEN
          blockers := blockers || 'No approved retention policy exists for employee documents, so none can be permanently deleted.'::text;
          ids := ARRAY[]::uuid[];
        ELSIF p_kind = 'PURGE_RECORDS' THEN
          ids := ARRAY(SELECT (jsonb_array_elements_text(coalesce(p_scope->'documentIds', '[]'::jsonb)))::uuid);
          SELECT count(*) INTO n FROM unnest(ids) x(id) WHERE NOT EXISTS (
            SELECT 1 FROM employee_documents d WHERE d.id = x.id AND d.withdrawn_at IS NOT NULL
              AND d.withdrawn_at <= now() - make_interval(months => doc_policy.retention_months));
          IF n > 0 THEN blockers := blockers || format('%s selected document(s) are not withdrawn or are still inside the %s-month retention period.', n, doc_policy.retention_months); END IF;
        ELSE
          ids := ARRAY(SELECT d.id FROM employee_documents d WHERE d.withdrawn_at IS NOT NULL
                         AND d.withdrawn_at <= now() - make_interval(months => doc_policy.retention_months));
        END IF;
        IF EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL AND scope_type = 'RECORD_TYPE' AND record_type = 'EMPLOYEE_DOCUMENT') THEN
          blockers := blockers || 'A legal hold covers employee documents.'::text;
        END IF;
        SELECT count(*) INTO n FROM employee_documents d JOIN legal_holds h ON h.employee_id = d.employee_id AND h.released_at IS NULL WHERE d.id = ANY(ids);
        IF n > 0 THEN blockers := blockers || format('%s document(s) belong to an employee under legal hold.', n); END IF;
        tables := jsonb_build_array(jsonb_build_object('table', 'employee_documents', 'rows', coalesce(cardinality(ids), 0), 'ids', to_jsonb(ids)));
        files := coalesce(cardinality(ids), 0);
      ELSIF p_kind = 'ACCOUNT_CLEANUP' THEN
        ids := ARRAY(SELECT (jsonb_array_elements_text(coalesce(p_scope->'userIds', '[]'::jsonb)))::uuid);
        SELECT count(*) INTO n FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.id = ANY(ids) AND (u.is_active OR r.name IN ('CEO','ARCHIVE_SERVICE'));
        IF n > 0 THEN blockers := blockers || format('%s selected account(s) are active, a CEO or a protected system identity.', n); END IF;
        SELECT count(*) INTO n FROM unnest(ids) x(id) WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = x.id);
        IF n > 0 THEN blockers := blockers || format('%s selected account(s) no longer exist.', n); END IF;
        FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                   WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confdeltype NOT IN ('n','d','c')
                     AND NOT (a.attname = 'user_id' AND c.conrelid::regclass::text = ANY (${ARR(["user_mfa", ...ACCOUNTS, "dashboard_preferences"])})) LOOP
          EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = ANY($1)', fk.child, fk.col) INTO n USING ids;
          IF n > 0 THEN blockers := blockers || format('%s %s record(s) refer to a selected account (it has history; keep it deactivated).', n, fk.child); END IF;
        END LOOP;
        tables := jsonb_build_array(jsonb_build_object('table', 'users', 'rows', coalesce(cardinality(ids), 0), 'ids', to_jsonb(ids)));
      ELSE
        RAISE EXCEPTION 'unknown operation kind' USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM backup_runs WHERE kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb AND verified_at IS NOT NULL
                       AND status IN ('COMPLETED','PARTIAL') AND verified_at > now() - interval '24 hours') THEN
        blockers := blockers || 'No verified full backup from the last 24 hours. Run and verify a backup first.'::text;
      END IF;
      RETURN jsonb_build_object('kind', p_kind, 'scope', p_scope, 'tables', tables, 'files', files, 'blockers', to_jsonb(blockers));
    END $fn$;

    CREATE FUNCTION dset_plan_hash(p_plan jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT encode(sha256(convert_to((p_plan - 'blockers')::text, 'UTF8')), 'hex')
    $fn$;

    CREATE FUNCTION dset_operation_execute(p_operation uuid) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      op data_operations%ROWTYPE; plan jsonb; tbls text[]; t text; f text; n bigint; total bigint := 0;
      requester record; ids uuid[]; keep uuid[]; fk record; digest text; doc_policy_id uuid;
      storage_tables text[] := ARRAY['attendance_correction_attachments','employee_contracts','employee_documents','employee_profile_photos','gate_pass_files','leave_request_attachments','procurement_documents'];
      touched text[] := ARRAY[]::text[];
    BEGIN
      SELECT * INTO op FROM data_operations WHERE id = p_operation FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'operation not found' USING ERRCODE = 'P0002'; END IF;
      IF op.status IN ('DB_COMMITTED','COMPLETED') THEN RETURN op.result; END IF;
      IF op.status <> 'PREVIEWED' THEN RAISE EXCEPTION 'operation is %', op.status USING ERRCODE = '55000'; END IF;
      IF op.created_at < now() - interval '30 minutes' THEN RAISE EXCEPTION 'preview expired; preview again' USING ERRCODE = '55000'; END IF;

      SELECT u.id, u.full_name, r.name AS role INTO requester FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = op.requested_by_user_id AND u.is_active;
      IF requester IS NULL THEN RAISE EXCEPTION 'requester is not an active user' USING ERRCODE = '42501'; END IF;
      IF op.kind = 'FULL_RESET' AND requester.role <> 'CEO' THEN RAISE EXCEPTION 'a full operational reset is CEO-only' USING ERRCODE = '42501'; END IF;
      IF requester.role <> 'CEO' AND NOT dset_has_permission(requester.id, 'data_management.execute') THEN
        RAISE EXCEPTION 'data_management.execute is required' USING ERRCODE = '42501';
      END IF;

      plan := dset_operation_plan(op.kind, op.scope);
      IF dset_plan_hash(plan) <> op.plan_hash THEN RAISE EXCEPTION 'the data changed since the preview; preview again' USING ERRCODE = '40001'; END IF;
      IF jsonb_array_length(plan->'blockers') > 0 THEN
        RAISE EXCEPTION 'blocked: %', plan->'blockers'->>0 USING ERRCODE = '55000';
      END IF;

      IF op.kind IN ('MODULE_RESET','BUSINESS_RESET','FULL_RESET') THEN
        tbls := dset_operation_tables(op.kind, op.scope);
        FOREACH t IN ARRAY tbls LOOP
          f := dset_operation_filter(op.kind, t);
          IF t = ANY(storage_tables) THEN
            EXECUTE format('INSERT INTO data_operation_items (operation_id, storage_key) SELECT $1, storage_key FROM public.%I WHERE storage_key IS NOT NULL ON CONFLICT DO NOTHING', t) USING op.id;
          END IF;
        END LOOP;
        FOREACH t IN ARRAY tbls LOOP EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', t); touched := touched || t; END LOOP;
        FOREACH t IN ARRAY tbls LOOP
          f := dset_operation_filter(op.kind, t);
          EXECUTE format('SELECT md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM public.%I x%s', t, CASE WHEN f IS NULL THEN '' ELSE ' WHERE ' || f END) INTO digest;
          EXECUTE format('DELETE FROM public.%I%s', t, CASE WHEN f IS NULL THEN '' ELSE ' WHERE ' || f END);
          GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
          INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, actor_user_id, actor_name)
            VALUES (op.id, op.kind, t, '*', n, rpad(digest, 64, '0'), requester.id, requester.full_name);
        END LOOP;
        IF op.kind = 'FULL_RESET' THEN
          keep := ARRAY(SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('CEO','ARCHIVE_SERVICE'));
          -- Configuration kept by the reset forgets who changed it (nullable references only).
          FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                     WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confdeltype NOT IN ('n','d','c') AND NOT a.attnotnull
                       AND c.connamespace = 'public'::regnamespace AND c.conrelid::regclass::text <> ALL (tbls || ARRAY['users','user_mfa','data_operations']) LOOP
            IF NOT (fk.child = ANY(touched)) THEN EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', fk.child); touched := touched || fk.child; END IF;
            EXECUTE format('UPDATE public.%I SET %I = NULL WHERE %I IS NOT NULL AND NOT (%I = ANY($1))', fk.child, fk.col, fk.col, fk.col) USING keep;
          END LOOP;
          DELETE FROM user_mfa WHERE NOT (user_id = ANY(keep));
          DELETE FROM dashboard_preferences WHERE NOT (user_id = ANY(keep));
          DELETE FROM users WHERE NOT (id = ANY(keep));
          GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
          INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, actor_user_id, actor_name)
            VALUES (op.id, op.kind, 'users', '*', n, repeat('0', 64), requester.id, requester.full_name);
        END IF;
        FOREACH t IN ARRAY touched LOOP EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', t); END LOOP;
      ELSIF op.kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP') THEN
        ids := ARRAY(SELECT (jsonb_array_elements_text(plan->'tables'->0->'ids'))::uuid);
        SELECT id INTO doc_policy_id FROM retention_policies WHERE record_type = 'EMPLOYEE_DOCUMENT' AND is_active;
        INSERT INTO data_operation_items (operation_id, storage_key) SELECT op.id, storage_key FROM employee_documents WHERE id = ANY(ids) ON CONFLICT DO NOTHING;
        INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, retention_policy_id, actor_user_id, actor_name)
          SELECT op.id, op.kind, 'employee_documents', d.id::text, 1, d.checksum_sha256, doc_policy_id, requester.id, requester.full_name
            FROM employee_documents d WHERE d.id = ANY(ids);
        ALTER TABLE employee_documents DISABLE TRIGGER USER;
        UPDATE employee_document_requests SET fulfilled_document_id = NULL WHERE fulfilled_document_id = ANY(ids);
        DELETE FROM recycle_bin_items WHERE entity_type = 'EMPLOYEE_DOCUMENT' AND entity_id = ANY(ids);
        DELETE FROM employee_documents WHERE id = ANY(ids);
        GET DIAGNOSTICS n = ROW_COUNT; total := n;
        ALTER TABLE employee_documents ENABLE TRIGGER USER;
      ELSIF op.kind = 'ACCOUNT_CLEANUP' THEN
        ids := ARRAY(SELECT (jsonb_array_elements_text(plan->'tables'->0->'ids'))::uuid);
        IF requester.id = ANY(ids) THEN RAISE EXCEPTION 'you cannot remove your own account' USING ERRCODE = '42501'; END IF;
        -- The account's own data (tables keyed by user_id) goes with it.
        FOREACH t IN ARRAY ${ARR(["user_mfa", ...ACCOUNTS, "dashboard_preferences"])} LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = t AND column_name = 'user_id') THEN
            EXECUTE format('DELETE FROM public.%I WHERE user_id = ANY($1)', t) USING ids;
          END IF;
        END LOOP;
        INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, actor_user_id, actor_name)
          SELECT op.id, op.kind, 'users', u.id::text, 1, encode(sha256(convert_to(u.email, 'UTF8')), 'hex'), requester.id, requester.full_name FROM users u WHERE u.id = ANY(ids);
        DELETE FROM users WHERE id = ANY(ids);
        GET DIAGNOSTICS n = ROW_COUNT; total := n;
      END IF;

      SELECT count(*) INTO n FROM data_operation_items WHERE operation_id = op.id;
      UPDATE data_operations SET status = CASE WHEN n = 0 THEN 'COMPLETED' ELSE 'DB_COMMITTED' END, executed_at = now(),
             completed_at = CASE WHEN n = 0 THEN now() END,
             result = jsonb_build_object('rowsRemoved', total, 'filesToRemove', n)
       WHERE id = op.id RETURNING result INTO plan;
      RETURN plan;
    END $fn$;

    REVOKE EXECUTE ON FUNCTION dset_operation_plan(text, jsonb) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION dset_plan_hash(jsonb) FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION dset_operation_execute(uuid) FROM PUBLIC;

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) || ' OR action IN (''RETENTION_POLICY_CHANGED'',''LEGAL_HOLD_PLACED'',''LEGAL_HOLD_RELEASED'',''DATA_OPERATION_PREVIEWED'',''DATA_OPERATION_EXECUTED'',''DATA_OPERATION_COMPLETED''))';
    END $$;

    INSERT INTO permissions (code, description, display_name, category) VALUES
      ('data_management.view', 'Preview data-management operations: exact scope, file counts and blockers. Changes nothing.', 'Preview Data Operations', 'Data Management'),
      ('data_management.execute', 'Run approved data-management operations (purges, clean-ups, module and business resets) after preview, backup and step-up. A full operational reset stays CEO-only.', 'Run Data Operations', 'Data Management'),
      ('retention.manage', 'Configure approved retention periods and place or release legal holds.', 'Manage Retention and Legal Holds', 'Data Management')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('data_management.view','data_management.execute','retention.manage')
       WHERE r.name = 'CEO' ON CONFLICT DO NOTHING;

    -- The remaining administrative bundles (V2.1 proposal §1).
    INSERT INTO permission_bundles (code, display_name, description) VALUES
      ('ADMIN_DOCUMENTS', 'Administration: Documents', 'Manage document templates and branding on issued documents. Employee files stay separately permissioned (confidential).'),
      ('ADMIN_RECORDS', 'Administration: Records', 'Correct business records: employee details and assignments, Employee IDs, attendance reopening and corrections. Grants no confidential HR or financial data.'),
      ('ADMIN_DATA_MANAGEMENT', 'Administration: Data Management', 'Preview and run approved data operations (never a full operational reset).'),
      ('ADMIN_RETENTION', 'Administration: Retention', 'Configure retention periods and legal holds.')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO permission_bundle_permissions (bundle_id, permission_id)
      SELECT b.id, p.id FROM permission_bundles b JOIN permissions p ON
        (b.code = 'ADMIN_DOCUMENTS' AND p.code IN ('cms.branding.manage'))
        OR (b.code = 'ADMIN_RECORDS' AND p.code IN ('employees.update','employees.transfer','employees.id_change','employees.status_change','attendance.reopen','attendance.correct'))
        OR (b.code = 'ADMIN_DATA_MANAGEMENT' AND p.code IN ('data_management.view','data_management.execute'))
        OR (b.code = 'ADMIN_RETENTION' AND p.code IN ('retention.manage'))
    ON CONFLICT DO NOTHING;
  `);
}

export async function down() {
  throw new Error("Administration Phase E is forward-only.");
}
