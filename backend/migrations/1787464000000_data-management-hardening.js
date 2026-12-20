// D-SET V2.1: data-management hardening and record-level retention purge.
//
// Replaces the Phase E planner/executor (same signatures) so that:
// - resets cannot remove protected records (employees, documents, contracts,
//   attendance, leave, gate passes, procurement) without an active approved
//   retention policy for each record type, with every row past its period;
// - administrative and deletion evidence (governance audit log, purge
//   evidence, data operations) is never deleted by any operation; references
//   to purged records are cleared and annotated in the audit metadata;
// - employee legal holds cover indirectly linked rows (attachments,
//   amendments, receipts, drivers);
// - previews carry a content digest of every affected table, so any change
//   (revision, storage key, content) invalidates them, not only counts;
// - execution locks policies, holds and the affected tables before it
//   re-plans, closing races between the checks and the deletion;
// - delegated executors (non-CEO) are bound to company-wide scope for resets,
//   their own site for record purges, the confidential-data permissions of
//   what they delete, and the account-protection rules;
// - the recovery backup must have been taken after the newest change to the
//   records in scope and be complete (no missing files);
// - RETENTION_PURGE removes eligible records of one record type with their
//   dependent records: past the approved period, not under a legal hold,
//   dependent records of other types past their own periods, and nothing
//   outside the purge still referring to them.
export const shorthands = undefined;

const ARR = (list) => `ARRAY[${list.map((t) => `'${t}'`).join(",")}]::text[]`;
const Q = (s) => `'${s.replace(/'/g, "''")}'`;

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
// The governance audit log is no longer part of any reset.
const WORKFORCE = ["employee_compensation_records", "employee_contracts", "employee_document_requests", "employee_documents",
  "employee_personal_details", "employee_profile_photos", "employee_custom_field_values", "employee_emergency_contacts",
  "employee_business_history", "temporary_assignments", "employment_assignments", "employees", "employee_contract_number_counters"];
const BUSINESS = ["recycle_bin_items", ...PROCUREMENT, ...GATE_PASS, ...FLEET, ...CATALOG, ...ATTENDANCE, ...LEAVE_ROTATION,
  "dashboard_preferences", ...WORKFORCE, ...ACTIVITY];
const ACCOUNTS = ["it_authority_requests", "password_recovery_tokens", "notification_preferences", "push_subscriptions",
  "report_saved_configs", "scheduler_nonces", "user_permission_bundle_assignments", "user_permission_overrides"];
const FULL = [...BUSINESS, ...ACCOUNTS];
// An account's own data, removed with it by account clean-up.
const ACCOUNT_OWNED = ["user_mfa", ...ACCOUNTS, "dashboard_preferences", "notification_reads"];
const MODULES = { gate_pass: GATE_PASS, fleet: FLEET, procurement: PROCUREMENT, catalog: CATALOG, attendance: ATTENDANCE, leave_rotation: LEAVE_ROTATION, activity: ACTIVITY };
const EVIDENCE = ["governance_audit_log", "purge_evidence", "data_operations", "data_operation_items"];
const EVIDENCE_ACTIONS = ["DATA_OPERATION_PREVIEWED", "DATA_OPERATION_EXECUTED", "DATA_OPERATION_COMPLETED", "RETENTION_POLICY_CHANGED", "LEGAL_HOLD_PLACED", "LEGAL_HOLD_RELEASED"];
const STORAGE_TABLES = ["attendance_correction_attachments", "employee_contracts", "employee_documents", "employee_profile_photos", "gate_pass_files", "leave_request_attachments", "procurement_documents"];

// Protected tables: record type and the date that starts the retention period.
const TYPE_TABLES = {
  EMPLOYEE_RECORD: { employees: "updated_at", employment_assignments: null, temporary_assignments: null, employee_business_history: null,
    employee_personal_details: null, employee_compensation_records: null, employee_emergency_contacts: null, employee_custom_field_values: null,
    employee_profile_photos: null, employee_document_requests: null },
  EMPLOYEE_DOCUMENT: { employee_documents: "uploaded_at" },
  EMPLOYEE_CONTRACT: { employee_contracts: "updated_at" },
  ATTENDANCE: { attendance_records: "attendance_date", attendance_events: null, attendance_amendments: null, attendance_correction_requests: null,
    attendance_correction_attachments: null, attendance_sessions: null, attendance_eligibility: null },
  LEAVE: { leave_requests: "updated_at", leave_request_messages: null, leave_request_attachments: null, employee_rotation_ledger: null,
    entitlement_lots: null, entitlement_adjustments: null, entitlement_allocations: null, rotation_enrollments: null },
  GATE_PASS: { gate_passes: "updated_at", gate_pass_items: null, gate_pass_files: null, gate_pass_audit_log: null },
  PROCUREMENT: Object.fromEntries(PROCUREMENT.filter((t) => !t.endsWith("_counters")).map((t) => [t, t === "material_demands" || t === "ipos" ? "updated_at" : null])),
  GOVERNANCE_AUDIT: { governance_audit_log: null },
};
const TABLE_TYPE = Object.fromEntries(Object.entries(TYPE_TABLES).flatMap(([type, tables]) => Object.entries(tables).map(([t, d]) => [t, [type, d]])));

// Deleting these needs the matching confidential-data authority (non-CEO).
const CONFIDENTIAL = {
  employee_documents: "employee_documents.manage", employee_profile_photos: "employee_documents.manage", employee_document_requests: "employee_documents.manage",
  employee_compensation_records: "compensation.change", employee_contracts: "contract.amend", employee_personal_details: "employees.update",
  employee_emergency_contacts: "employees.update", leave_request_attachments: "leave.manage", attendance_correction_attachments: "attendance.corrections.review",
};

// Record-level purge graphs: ordered children-first; each entry selects
// (root_id, row_id) pairs for the root ids in $1. depType/depDate: rows of
// another protected type that must also be past that type's period.
const P = (table, sql, depType = null, depDate = null) => ({ table, sql, depType, depDate });
const byEmp = (t) => `SELECT employee_id, ctid FROM ${t} WHERE employee_id = ANY($1)`;
const GRAPHS = {
  EMPLOYEE_DOCUMENT: {
    roots: "SELECT d.id, d.employee_id FROM employee_documents d WHERE d.withdrawn_at IS NOT NULL AND d.withdrawn_at <= $1",
    graph: [P("recycle_bin_items", "SELECT entity_id, ctid FROM recycle_bin_items WHERE entity_type = 'EMPLOYEE_DOCUMENT' AND entity_id = ANY($1)"),
      P("employee_documents", "SELECT id, ctid FROM employee_documents WHERE id = ANY($1)")],
  },
  EMPLOYEE_CONTRACT: {
    roots: "SELECT c.id, c.employee_id FROM employee_contracts c WHERE c.status IN ('SUPERSEDED','EXPIRED','TERMINATED') AND GREATEST(c.updated_at, COALESCE(c.effective_end_date::timestamptz, c.updated_at)) <= $1",
    graph: [P("employee_contracts", "SELECT id, ctid FROM employee_contracts WHERE id = ANY($1)")],
  },
  ATTENDANCE: {
    roots: "SELECT r.id, r.employee_id FROM attendance_records r WHERE r.attendance_date::timestamptz <= $1",
    graph: [
      P("attendance_correction_attachments", "SELECT q.record_id, a.ctid FROM attendance_correction_attachments a JOIN attendance_correction_requests q ON q.id = a.correction_id WHERE q.record_id = ANY($1)"),
      P("attendance_amendments", "SELECT record_id, ctid FROM attendance_amendments WHERE record_id = ANY($1)"),
      P("attendance_events", "SELECT record_id, ctid FROM attendance_events WHERE record_id = ANY($1)"),
      P("attendance_correction_requests", "SELECT record_id, ctid FROM attendance_correction_requests WHERE record_id = ANY($1)"),
      P("attendance_records", "SELECT id, ctid FROM attendance_records WHERE id = ANY($1)")],
  },
  LEAVE: {
    roots: "SELECT r.id, r.employee_id FROM leave_requests r WHERE r.status IN ('APPROVED','REJECTED','CANCELLED') AND GREATEST(r.updated_at, r.end_date::timestamptz) <= $1",
    graph: [P("leave_request_attachments", "SELECT request_id, ctid FROM leave_request_attachments WHERE request_id = ANY($1)"),
      P("leave_request_messages", "SELECT request_id, ctid FROM leave_request_messages WHERE request_id = ANY($1)"),
      P("leave_requests", "SELECT id, ctid FROM leave_requests WHERE id = ANY($1)")],
  },
  GATE_PASS: {
    roots: "SELECT g.id, NULL::uuid FROM gate_passes g WHERE g.status IN ('COMPLETED','REJECTED','CANCELLED') AND g.updated_at <= $1",
    graph: ["gate_pass_files", "gate_pass_items", "gate_pass_audit_log"].map((t) => P(t, `SELECT gate_pass_id, ctid FROM ${t} WHERE gate_pass_id = ANY($1)`))
      .concat(P("gate_passes", "SELECT id, ctid FROM gate_passes WHERE id = ANY($1)")),
  },
  PROCUREMENT: {
    roots: `SELECT d.id, NULL::uuid FROM material_demands d WHERE d.status IN ('REJECTED','COMPLETED','IPO_CANCELLED') AND d.updated_at <= $1
              AND NOT EXISTS (SELECT 1 FROM ipos i WHERE i.demand_id = d.id AND (i.status NOT IN ('COMPLETED','CANCELLED') OR i.updated_at > $1))`,
    graph: [
      P("carry_forward_allocations", "SELECT l.demand_id, c.ctid FROM carry_forward_allocations c JOIN material_demand_lines l ON l.id = c.target_demand_line_id WHERE l.demand_id = ANY($1)"),
      P("material_receipt_lines", "SELECT i.demand_id, x.ctid FROM material_receipt_lines x JOIN material_receipts mr ON mr.id = x.receipt_id JOIN delivery_challans dc ON dc.id = mr.dc_id JOIN ipos i ON i.id = dc.ipo_id WHERE i.demand_id = ANY($1)"),
      P("material_receipts", "SELECT i.demand_id, x.ctid FROM material_receipts x JOIN delivery_challans dc ON dc.id = x.dc_id JOIN ipos i ON i.id = dc.ipo_id WHERE i.demand_id = ANY($1)"),
      P("delivery_challan_lines", "SELECT i.demand_id, x.ctid FROM delivery_challan_lines x JOIN delivery_challans dc ON dc.id = x.dc_id JOIN ipos i ON i.id = dc.ipo_id WHERE i.demand_id = ANY($1)"),
      P("delivery_challans", "SELECT i.demand_id, x.ctid FROM delivery_challans x JOIN ipos i ON i.id = x.ipo_id WHERE i.demand_id = ANY($1)"),
      P("procurement_documents", "SELECT i.demand_id, x.ctid FROM procurement_documents x JOIN ipos i ON i.id = x.ipo_id WHERE i.demand_id = ANY($1)"),
      P("procurement_audit_log", "SELECT i.demand_id, x.ctid FROM procurement_audit_log x JOIN ipos i ON i.id = x.ipo_id WHERE i.demand_id = ANY($1)"),
      P("ipo_purchase_events", "SELECT i.demand_id, x.ctid FROM ipo_purchase_events x JOIN ipo_lines l ON l.id = x.ipo_line_id JOIN ipos i ON i.id = l.ipo_id WHERE i.demand_id = ANY($1)"),
      P("ipo_lines", "SELECT i.demand_id, x.ctid FROM ipo_lines x JOIN ipos i ON i.id = x.ipo_id WHERE i.demand_id = ANY($1)"),
      P("ipos", "SELECT demand_id, ctid FROM ipos WHERE demand_id = ANY($1)"),
      P("material_demand_line_dispositions", "SELECT l.demand_id, x.ctid FROM material_demand_line_dispositions x JOIN material_demand_lines l ON l.id = x.demand_line_id WHERE l.demand_id = ANY($1)"),
      P("material_demand_pricing_lines", "SELECT p.demand_id, x.ctid FROM material_demand_pricing_lines x JOIN material_demand_pricing p ON p.id = x.pricing_id WHERE p.demand_id = ANY($1)"),
      P("material_demand_approvals", "SELECT demand_id, ctid FROM material_demand_approvals WHERE demand_id = ANY($1)"),
      P("material_demand_pricing", "SELECT demand_id, ctid FROM material_demand_pricing WHERE demand_id = ANY($1)"),
      P("material_demand_audit_log", "SELECT demand_id, ctid FROM material_demand_audit_log WHERE demand_id = ANY($1)"),
      P("material_demand_lines", "SELECT demand_id, ctid FROM material_demand_lines WHERE demand_id = ANY($1)"),
      P("material_demands", "SELECT id, ctid FROM material_demands WHERE id = ANY($1)")],
  },
  EMPLOYEE_RECORD: {
    roots: "SELECT e.id, e.id FROM employees e WHERE e.status IN ('RESIGNED','TERMINATED') AND e.updated_at <= $1",
    graph: [
      P("recycle_bin_items", byEmp("recycle_bin_items")),
      P("employee_document_requests", byEmp("employee_document_requests")),
      P("employee_documents", byEmp("employee_documents"), "EMPLOYEE_DOCUMENT", "uploaded_at"),
      P("employee_contracts", byEmp("employee_contracts"), "EMPLOYEE_CONTRACT", "updated_at"),
      P("employee_profile_photos", byEmp("employee_profile_photos")),
      P("attendance_correction_attachments", "SELECT q.employee_id, a.ctid FROM attendance_correction_attachments a JOIN attendance_correction_requests q ON q.id = a.correction_id WHERE q.employee_id = ANY($1)", "ATTENDANCE", "created_at"),
      P("attendance_amendments", "SELECT r.employee_id, a.ctid FROM attendance_amendments a JOIN attendance_records r ON r.id = a.record_id WHERE r.employee_id = ANY($1)", "ATTENDANCE", "created_at"),
      P("attendance_events", byEmp("attendance_events"), "ATTENDANCE", "created_at"),
      P("attendance_correction_requests", byEmp("attendance_correction_requests"), "ATTENDANCE", "created_at"),
      P("attendance_records", byEmp("attendance_records"), "ATTENDANCE", "attendance_date"),
      P("attendance_eligibility", byEmp("attendance_eligibility")),
      P("leave_request_attachments", "SELECT r.employee_id, a.ctid FROM leave_request_attachments a JOIN leave_requests r ON r.id = a.request_id WHERE r.employee_id = ANY($1)", "LEAVE", "created_at"),
      P("leave_request_messages", "SELECT r.employee_id, m.ctid FROM leave_request_messages m JOIN leave_requests r ON r.id = m.request_id WHERE r.employee_id = ANY($1)", "LEAVE", "created_at"),
      P("entitlement_allocations", byEmp("entitlement_allocations")),
      P("entitlement_lots", byEmp("entitlement_lots")),
      P("entitlement_adjustments", byEmp("entitlement_adjustments")),
      P("employee_rotation_ledger", byEmp("employee_rotation_ledger")),
      P("rotation_enrollments", byEmp("rotation_enrollments")),
      P("leave_requests", byEmp("leave_requests"), "LEAVE", "updated_at"),
      ...["employee_compensation_records", "employee_business_history", "employee_custom_field_values", "employee_emergency_contacts",
        "employee_personal_details", "temporary_assignments", "employment_assignments"].map((t) => P(t, byEmp(t))),
      P("employees", "SELECT id, ctid FROM employees WHERE id = ANY($1)")],
  },
  GOVERNANCE_AUDIT: {
    roots: `SELECT g.id, g.target_employee_id FROM governance_audit_log g WHERE g.created_at <= $1 AND g.action <> ALL (${ARR(EVIDENCE_ACTIONS)})`,
    graph: [P("governance_audit_log", "SELECT id, ctid FROM governance_audit_log WHERE id = ANY($1)")],
  },
};
// Rows linked to an employee outside the employee's own record (legal holds).
const HOLD_LINKS = [P("drivers", byEmp("drivers")),
  P("material_receipts", "SELECT physical_receiver_employee_id, ctid FROM material_receipts WHERE physical_receiver_employee_id = ANY($1)")];

const graphRows = () => Object.entries(GRAPHS).flatMap(([type, g]) => g.graph.map((e, i) =>
  `(${Q(type)}, ${i}, ${Q(e.table)}, ${Q(e.sql)}, ${e.depType ? Q(e.depType) : "NULL"}, ${e.depDate ? Q(e.depDate) : "NULL"})`))
  .concat(HOLD_LINKS.map((e, i) => `('EMPLOYEE_LINKS', ${i}, ${Q(e.table)}, ${Q(e.sql)}, NULL, NULL)`)).join(",\n        ");

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE data_operations DROP CONSTRAINT data_operations_kind_check;
    ALTER TABLE data_operations ADD CONSTRAINT data_operations_kind_check
      CHECK (kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP','ACCOUNT_CLEANUP','MODULE_RESET','BUSINESS_RESET','FULL_RESET','RETENTION_PURGE'));

    CREATE OR REPLACE FUNCTION dset_operation_tables(p_kind text, p_scope jsonb) RETURNS text[]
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

    -- No operation filters rows any more: evidence tables are never in scope.
    CREATE OR REPLACE FUNCTION dset_operation_filter(p_kind text, p_table text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$ SELECT NULL::text $fn$;

    CREATE FUNCTION dset_table_type(p_table text, OUT record_type text, OUT date_col text)
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT v.t, v.d FROM (VALUES ${Object.entries(TABLE_TYPE).map(([t, [ty, d]]) => `(${Q(t)}, ${Q(ty)}, ${d ? Q(d) : "NULL"})`).join(", ")}) v(tbl, t, d)
       WHERE v.tbl = p_table
    $fn$;
    CREATE FUNCTION dset_table_permission(p_table text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT v.p FROM (VALUES ${Object.entries(CONFIDENTIAL).map(([t, p]) => `(${Q(t)}, ${Q(p)})`).join(", ")}) v(t, p) WHERE v.t = p_table
    $fn$;
    CREATE FUNCTION dset_purge_graph(p_type text) RETURNS TABLE(ord int, tbl text, pair_sql text, dep_type text, dep_date text)
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT v.o, v.t, v.s, v.dt, v.dd FROM (VALUES
        ${graphRows()}
      ) v(ty, o, t, s, dt, dd) WHERE v.ty = p_type ORDER BY v.o
    $fn$;
    CREATE FUNCTION dset_purge_roots_sql(p_type text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT v.s FROM (VALUES ${Object.entries(GRAPHS).map(([t, g]) => `(${Q(t)}, ${Q(g.roots)})`).join(", ")}) v(t, s) WHERE v.t = p_type
    $fn$;
    CREATE FUNCTION dset_minus(a uuid[], b uuid[]) RETURNS uuid[]
      LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $fn$
      SELECT coalesce(array_agg(x ORDER BY x), ARRAY[]::uuid[]) FROM (SELECT unnest(a) EXCEPT SELECT unnest(b)) s(x)
    $fn$;
    -- Newest creation/change time of the rows in scope (for backup coverage).
    CREATE FUNCTION dset_newest(p_table text, p_pair text, p_roots uuid[]) RETURNS timestamptz
      LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $fn$
    DECLARE cols text; result timestamptz;
    BEGIN
      SELECT string_agg(format('x.%I', column_name), ', ') INTO cols FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = p_table AND column_name IN ('created_at','updated_at','uploaded_at') AND data_type LIKE 'timestamp%';
      IF cols IS NULL THEN RETURN NULL; END IF;
      EXECUTE format('SELECT max(GREATEST(%s)) FROM public.%I x%s', cols, p_table,
        CASE WHEN p_pair IS NULL THEN '' ELSE format(' WHERE x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', p_pair) END)
        INTO result USING p_roots;
      RETURN result;
    END $fn$;
    REVOKE EXECUTE ON FUNCTION dset_table_type(text), dset_table_permission(text), dset_purge_graph(text), dset_purge_roots_sql(text),
      dset_minus(uuid[], uuid[]), dset_newest(text, text, uuid[]) FROM PUBLIC;

    CREATE OR REPLACE FUNCTION dset_operation_plan(p_kind text, p_scope jsonb) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      v_req uuid; req record; is_ceo boolean := false; company_wide boolean := false;
      tbls text[]; t text; n bigint; fk record; g record; blockers text[] := ARRAY[]::text[]; tables jsonb := '[]'::jsonb;
      files bigint := 0; ids uuid[]; roots uuid[] := ARRAY[]::uuid[]; bad uuid[]; held uuid[]; pol record; dpol record; doc_policy record;
      ty text; tt record; perm text; digest text; newest timestamptz; ts timestamptz; cutoff timestamptz; rsql text; cpair text;
      changed boolean; v_policy uuid; loops int := 0; ex_hold int := 0; ex_scope int := 0; ex_retention int := 0; ex_deps int := 0; keep uuid[];
      storage_tables text[] := ${ARR(STORAGE_TABLES)};
    BEGIN
      BEGIN v_req := (p_scope->>'requester')::uuid; EXCEPTION WHEN others THEN v_req := NULL; END;
      SELECT u.id, u.site_id, r.name AS role INTO req FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = v_req AND u.is_active;
      IF req.id IS NULL THEN
        blockers := blockers || 'The requesting account is not an active user.'::text;
      ELSE
        is_ceo := req.role = 'CEO'; company_wide := req.role IN ('CEO','IT_MANAGER');
      END IF;
      held := ARRAY(SELECT employee_id FROM legal_holds WHERE released_at IS NULL AND scope_type = 'EMPLOYEE' AND employee_id IS NOT NULL);

      IF p_kind IN ('MODULE_RESET','BUSINESS_RESET','FULL_RESET') THEN
        tbls := dset_operation_tables(p_kind, p_scope);
        IF tbls IS NULL THEN RAISE EXCEPTION 'unknown module' USING ERRCODE = '22023'; END IF;
        IF tbls && ${ARR(EVIDENCE)} THEN RAISE EXCEPTION 'evidence tables can never be reset'; END IF;
        IF req.id IS NOT NULL AND NOT company_wide THEN
          blockers := blockers || 'A reset affects every site; it needs company-wide administration (CEO or IT Manager).'::text;
        END IF;
        FOREACH t IN ARRAY tbls LOOP
          EXECUTE format('SELECT count(*), md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM public.%I x', t) INTO n, digest;
          tables := tables || jsonb_build_object('table', t, 'rows', n, 'digest', digest);
          IF n > 0 THEN
            newest := GREATEST(newest, dset_newest(t, NULL, NULL));
            IF t = ANY(storage_tables) THEN EXECUTE format('SELECT count(*) FROM public.%I WHERE storage_key IS NOT NULL', t) INTO n; files := files + n; END IF;
            SELECT * INTO tt FROM dset_table_type(t);
            IF tt.record_type IS NOT NULL THEN
              SELECT * INTO pol FROM retention_policies WHERE record_type = tt.record_type AND is_active;
              IF pol.id IS NULL THEN
                blockers := blockers || format('%s holds %s records and no approved retention policy covers them; protected records cannot be deleted.', t, tt.record_type);
              ELSIF tt.date_col IS NOT NULL THEN
                EXECUTE format('SELECT count(*) FROM public.%I WHERE %I > now() - make_interval(months => $1)', t, tt.date_col) INTO n USING pol.retention_months;
                IF n > 0 THEN blockers := blockers || format('%s %s record(s) are inside the approved %s-month retention period.', n, t, pol.retention_months); END IF;
              END IF;
              IF EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL AND scope_type = 'RECORD_TYPE' AND record_type = tt.record_type) THEN
                blockers := blockers || format('A legal hold covers %s records (%s).', tt.record_type, t);
              END IF;
            END IF;
            perm := dset_table_permission(t);
            IF perm IS NOT NULL AND req.id IS NOT NULL AND NOT is_ceo AND NOT dset_has_permission(req.id, perm) THEN
              blockers := blockers || format('Deleting %s requires the %s permission.', t, perm);
            END IF;
          END IF;
          FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                     WHERE c.contype = 'f' AND c.confrelid = format('public.%I', t)::regclass AND c.confdeltype NOT IN ('n','d')
                       AND c.connamespace = 'public'::regnamespace AND NOT (c.conrelid::regclass::text = ANY(tbls)) LOOP
            IF fk.child IN ('users','governance_audit_log') OR (p_kind = 'FULL_RESET' AND fk.child IN ('backup_runs','backup_uploads')) THEN CONTINUE; END IF;
            EXECUTE format('SELECT count(*) FROM public.%I WHERE %I IS NOT NULL', fk.child, fk.col) INTO n;
            IF n > 0 THEN blockers := blockers || format('%s %s record(s) still refer to %s; include or clear them first.', n, fk.child, t); END IF;
          END LOOP;
        END LOOP;
        IF cardinality(held) > 0 THEN
          FOR g IN SELECT * FROM dset_purge_graph('EMPLOYEE_RECORD') UNION ALL SELECT * FROM dset_purge_graph('EMPLOYEE_LINKS') LOOP
            IF g.tbl = ANY(tbls) THEN
              EXECUTE format('SELECT count(*) FROM (%s) p', g.pair_sql) INTO n USING held;
              IF n > 0 THEN blockers := blockers || format('A legal hold covers %s %s record(s) linked to a held employee.', n, g.tbl); END IF;
            END IF;
          END LOOP;
        END IF;
        IF p_kind = 'FULL_RESET' THEN
          -- Accounts named in the retained audit trail are kept (deactivated).
          keep := ARRAY(SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('CEO','ARCHIVE_SERVICE')
                        UNION SELECT actor_user_id FROM governance_audit_log);
          SELECT count(*), md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) INTO n, digest FROM users x WHERE NOT (x.id = ANY(keep));
          tables := tables || jsonb_build_object('table', 'users', 'rows', n, 'digest', digest,
            'keptForAudit', (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ANY(keep) AND r.name NOT IN ('CEO','ARCHIVE_SERVICE')));
        END IF;

      ELSIF p_kind = 'RETENTION_PURGE' THEN
        ty := p_scope->>'recordType';
        IF dset_purge_roots_sql(coalesce(ty, '')) IS NULL THEN RAISE EXCEPTION 'unknown record type' USING ERRCODE = '22023'; END IF;
        SELECT * INTO pol FROM retention_policies WHERE record_type = ty AND is_active;
        IF pol.id IS NULL THEN
          blockers := blockers || format('No approved retention policy exists for %s records, so none can be permanently deleted.', ty);
        ELSE
          cutoff := now() - make_interval(months => pol.retention_months); v_policy := pol.id;
          IF EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL AND scope_type = 'RECORD_TYPE' AND record_type = ty) THEN
            blockers := blockers || format('A legal hold covers %s records.', ty);
          END IF;
          rsql := dset_purge_roots_sql(ty);
          EXECUTE format('SELECT coalesce(array_agg(id ORDER BY id), ''{}''), coalesce(array_agg(id ORDER BY id) FILTER (WHERE emp = ANY($2)), ''{}'') FROM (%s) r(id, emp)', rsql)
            INTO roots, bad USING cutoff, held;
          ex_hold := cardinality(bad); roots := dset_minus(roots, bad);
          IF req.id IS NOT NULL AND NOT company_wide THEN
            IF ty IN ('GATE_PASS','PROCUREMENT','GOVERNANCE_AUDIT') THEN
              blockers := blockers || format('Purging %s records needs company-wide administration (CEO or IT Manager).', ty);
            ELSE
              EXECUTE format('SELECT coalesce(array_agg(r.id), ''{}'') FROM (%s) r(id, emp) LEFT JOIN employees e ON e.id = r.emp WHERE r.id = ANY($2) AND e.primary_site_id IS DISTINCT FROM $3', rsql)
                INTO bad USING cutoff, roots, req.site_id;
              ex_scope := cardinality(bad); roots := dset_minus(roots, bad);
            END IF;
          END IF;
          -- Dependent records of other protected types must be past their own period.
          FOR g IN SELECT * FROM dset_purge_graph(ty) WHERE dep_type IS NOT NULL LOOP
            SELECT * INTO dpol FROM retention_policies WHERE record_type = g.dep_type AND is_active;
            IF dpol.id IS NULL OR EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL AND scope_type = 'RECORD_TYPE' AND record_type = g.dep_type) THEN
              EXECUTE format('SELECT coalesce(array_agg(DISTINCT p.root), ''{}'') FROM (%s) p(root, rid)', g.pair_sql) INTO bad USING roots;
            ELSE
              EXECUTE format('SELECT coalesce(array_agg(DISTINCT p.root), ''{}'') FROM (%s) p(root, rid) JOIN public.%I x ON x.ctid = p.rid WHERE x.%I > now() - make_interval(months => $2)',
                g.pair_sql, g.tbl, g.dep_date) INTO bad USING roots, dpol.retention_months;
            END IF;
            ex_retention := ex_retention + cardinality(bad); roots := dset_minus(roots, bad);
          END LOOP;
          -- Nothing left behind may still refer to what is deleted.
          LOOP
            changed := false; loops := loops + 1;
            FOR g IN SELECT * FROM dset_purge_graph(ty) LOOP
              FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col, af.attname AS refcol
                          FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                          JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
                         WHERE c.contype = 'f' AND c.confrelid = format('public.%I', g.tbl)::regclass AND c.confdeltype IN ('r','a','c')
                           AND c.connamespace = 'public'::regnamespace AND c.conrelid::regclass::text <> 'governance_audit_log' LOOP
                SELECT x.pair_sql INTO cpair FROM dset_purge_graph(ty) x WHERE x.tbl = fk.child;
                EXECUTE format('SELECT coalesce(array_agg(DISTINCT p.root), ''{}'') FROM (%s) p(root, rid) JOIN public.%I x ON x.ctid = p.rid WHERE EXISTS (SELECT 1 FROM public.%I c WHERE c.%I = x.%I%s)',
                  g.pair_sql, g.tbl, fk.child, fk.col, fk.refcol,
                  CASE WHEN cpair IS NULL THEN '' ELSE format(' AND c.ctid NOT IN (SELECT q.rid FROM (%s) q(root, rid))', cpair) END) INTO bad USING roots;
                IF cardinality(bad) > 0 THEN ex_deps := ex_deps + cardinality(bad); roots := dset_minus(roots, bad); changed := true; END IF;
              END LOOP;
            END LOOP;
            EXIT WHEN NOT changed OR loops >= 20;
          END LOOP;
          IF cardinality(roots) = 0 THEN blockers := blockers || format('No %s records are eligible for purge.', ty); END IF;
        END IF;
        FOR g IN SELECT * FROM dset_purge_graph(coalesce(ty, '')) LOOP
          EXECUTE format('SELECT count(*), md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM public.%I x WHERE x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', g.tbl, g.pair_sql)
            INTO n, digest USING roots;
          tables := tables || jsonb_build_object('table', g.tbl, 'rows', n, 'digest', digest);
          IF n > 0 THEN
            newest := GREATEST(newest, dset_newest(g.tbl, g.pair_sql, roots));
            IF g.tbl = ANY(storage_tables) THEN
              EXECUTE format('SELECT count(*) FROM public.%I x WHERE x.storage_key IS NOT NULL AND x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', g.tbl, g.pair_sql) INTO n USING roots;
              files := files + n;
            END IF;
            perm := dset_table_permission(g.tbl);
            IF perm IS NOT NULL AND req.id IS NOT NULL AND NOT is_ceo AND NOT dset_has_permission(req.id, perm) THEN
              blockers := blockers || format('Deleting %s requires the %s permission.', g.tbl, perm);
            END IF;
          END IF;
        END LOOP;

      ELSIF p_kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP') THEN
        SELECT * INTO doc_policy FROM retention_policies WHERE record_type = 'EMPLOYEE_DOCUMENT' AND is_active;
        IF doc_policy IS NULL THEN
          blockers := blockers || 'No approved retention policy exists for employee documents, so none can be permanently deleted.'::text;
          ids := ARRAY[]::uuid[];
        ELSIF p_kind = 'PURGE_RECORDS' THEN
          ids := ARRAY(SELECT DISTINCT (jsonb_array_elements_text(coalesce(p_scope->'documentIds', '[]'::jsonb)))::uuid ORDER BY 1);
          SELECT count(*) INTO n FROM unnest(ids) x(id) WHERE NOT EXISTS (
            SELECT 1 FROM employee_documents d WHERE d.id = x.id AND d.withdrawn_at IS NOT NULL
              AND d.withdrawn_at <= now() - make_interval(months => doc_policy.retention_months));
          IF n > 0 THEN blockers := blockers || format('%s selected document(s) are not withdrawn or are still inside the %s-month retention period.', n, doc_policy.retention_months); END IF;
        ELSE
          ids := ARRAY(SELECT d.id FROM employee_documents d WHERE d.withdrawn_at IS NOT NULL
                         AND d.withdrawn_at <= now() - make_interval(months => doc_policy.retention_months) ORDER BY d.id);
        END IF;
        IF EXISTS (SELECT 1 FROM legal_holds WHERE released_at IS NULL AND scope_type = 'RECORD_TYPE' AND record_type = 'EMPLOYEE_DOCUMENT') THEN
          blockers := blockers || 'A legal hold covers employee documents.'::text;
        END IF;
        SELECT count(*) INTO n FROM employee_documents d WHERE d.id = ANY(ids) AND d.employee_id = ANY(held);
        IF n > 0 THEN blockers := blockers || format('%s document(s) belong to an employee under legal hold.', n); END IF;
        IF req.id IS NOT NULL AND NOT is_ceo AND NOT dset_has_permission(req.id, 'employee_documents.manage') THEN
          blockers := blockers || 'Deleting employee documents requires the employee_documents.manage permission.'::text;
        END IF;
        IF req.id IS NOT NULL AND NOT company_wide THEN
          SELECT count(*) INTO n FROM employee_documents d JOIN employees e ON e.id = d.employee_id WHERE d.id = ANY(ids) AND e.primary_site_id IS DISTINCT FROM req.site_id;
          IF n > 0 THEN blockers := blockers || format('%s document(s) belong to employees outside your site.', n); END IF;
        END IF;
        SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) INTO digest FROM employee_documents x WHERE x.id = ANY(ids);
        newest := dset_newest('employee_documents', 'SELECT id, ctid FROM employee_documents WHERE id = ANY($1)', ids);
        tables := jsonb_build_array(jsonb_build_object('table', 'employee_documents', 'rows', coalesce(cardinality(ids), 0), 'ids', to_jsonb(ids), 'digest', digest));
        files := coalesce(cardinality(ids), 0);

      ELSIF p_kind = 'ACCOUNT_CLEANUP' THEN
        ids := ARRAY(SELECT DISTINCT (jsonb_array_elements_text(coalesce(p_scope->'userIds', '[]'::jsonb)))::uuid ORDER BY 1);
        SELECT count(*) INTO n FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.id = ANY(ids) AND (u.is_active OR r.name IN ('CEO','ARCHIVE_SERVICE'));
        IF n > 0 THEN blockers := blockers || format('%s selected account(s) are active, a CEO or a protected system identity.', n); END IF;
        SELECT count(*) INTO n FROM unnest(ids) x(id) WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = x.id);
        IF n > 0 THEN blockers := blockers || format('%s selected account(s) no longer exist.', n); END IF;
        IF v_req = ANY(ids) THEN blockers := blockers || 'You cannot remove your own account.'::text; END IF;
        IF req.id IS NOT NULL AND NOT is_ceo THEN
          -- The same account protection as every other account action.
          SELECT count(*) INTO n FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ANY(ids) AND r.name = 'IT_MANAGER';
          IF n > 0 THEN blockers := blockers || 'Only a CEO can remove an IT Manager account.'::text; END IF;
          SELECT count(*) INTO n FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ANY(ids) AND r.name = 'UPPER_MANAGEMENT';
          IF n > 0 AND NOT dset_has_permission(req.id, 'users.manage_um') THEN blockers := blockers || 'Removing an Upper Management account requires the users.manage_um permission.'::text; END IF;
          IF NOT dset_has_permission(req.id, 'users.deactivate') THEN blockers := blockers || 'Removing accounts requires the users.deactivate permission.'::text; END IF;
          IF NOT company_wide THEN
            SELECT count(*) INTO n FROM users u WHERE u.id = ANY(ids) AND u.site_id IS DISTINCT FROM req.site_id;
            IF n > 0 THEN blockers := blockers || format('%s selected account(s) are outside your site.', n); END IF;
          END IF;
        END IF;
        FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                   WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confdeltype NOT IN ('n','d')
                     AND NOT (a.attname = 'user_id' AND c.conrelid::regclass::text = ANY (${ARR(ACCOUNT_OWNED)})) LOOP
          EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = ANY($1)', fk.child, fk.col) INTO n USING ids;
          IF n > 0 THEN blockers := blockers || format('%s %s record(s) refer to a selected account (it has history; keep it deactivated).', n, fk.child); END IF;
        END LOOP;
        SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) INTO digest FROM users x WHERE x.id = ANY(ids);
        newest := dset_newest('users', 'SELECT id, ctid FROM users WHERE id = ANY($1)', ids);
        tables := jsonb_build_array(jsonb_build_object('table', 'users', 'rows', coalesce(cardinality(ids), 0), 'ids', to_jsonb(ids), 'digest', digest));
      ELSE
        RAISE EXCEPTION 'unknown operation kind' USING ERRCODE = '22023';
      END IF;

      IF NOT EXISTS (SELECT 1 FROM backup_runs WHERE kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb AND verified_at IS NOT NULL
                       AND status IN ('COMPLETED','PARTIAL') AND coalesce(files_missing, 0) = 0 AND verified_at > now() - interval '24 hours') THEN
        blockers := blockers || 'No verified full backup from the last 24 hours. Run and verify a backup first.'::text;
      ELSIF newest IS NOT NULL AND NOT EXISTS (SELECT 1 FROM backup_runs WHERE kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb AND verified_at IS NOT NULL
                       AND status IN ('COMPLETED','PARTIAL') AND coalesce(files_missing, 0) = 0 AND verified_at > now() - interval '24 hours'
                       AND coalesce(started_at, created_at) >= newest) THEN
        blockers := blockers || 'The latest verified backup was taken before some records in scope were last changed, so it would not cover them. Run and verify a new backup first.'::text;
      END IF;
      RETURN jsonb_build_object('kind', p_kind, 'scope', p_scope, 'tables', tables, 'files', files, 'blockers', to_jsonb(blockers),
        'roots', CASE WHEN p_kind = 'RETENTION_PURGE' THEN to_jsonb(roots) END, 'policyId', v_policy,
        'excluded', CASE WHEN p_kind = 'RETENTION_PURGE' THEN jsonb_build_object('legalHold', ex_hold, 'outsideScope', ex_scope, 'dependentRetention', ex_retention, 'stillReferenced', ex_deps) END);
    END $fn$;

    -- Keeps audit rows about purged records: the reference is cleared and the
    -- purged id is recorded in the row's metadata with the operation id.
    CREATE FUNCTION dset_annotate_audit(p_op uuid, p_column text, p_ids uuid[]) RETURNS void
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
    BEGIN
      EXECUTE format('UPDATE governance_audit_log SET metadata = coalesce(metadata, ''{}''::jsonb) || jsonb_build_object(%L, %I::text, ''purgeOperationId'', $2::text), %I = NULL WHERE %I = ANY($1)',
        'purged_' || p_column, p_column, p_column, p_column) USING p_ids, p_op;
    END $fn$;
    REVOKE EXECUTE ON FUNCTION dset_annotate_audit(uuid, text, uuid[]) FROM PUBLIC;

    CREATE OR REPLACE FUNCTION dset_operation_execute(p_operation uuid) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      op data_operations%ROWTYPE; plan jsonb; tbls text[]; t text; n bigint; total bigint := 0;
      requester record; ids uuid[]; keep uuid[]; protected_keep uuid[]; fk record; g record; digest text; doc_policy_id uuid; ty text;
      storage_tables text[] := ${ARR(STORAGE_TABLES)};
      touched text[] := ARRAY[]::text[];
    BEGIN
      PERFORM set_config('lock_timeout', '15s', true);
      SELECT * INTO op FROM data_operations WHERE id = p_operation FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'operation not found' USING ERRCODE = 'P0002'; END IF;
      IF op.status IN ('DB_COMMITTED','COMPLETED') THEN RETURN op.result; END IF;
      IF op.status <> 'PREVIEWED' THEN RAISE EXCEPTION 'operation is %', op.status USING ERRCODE = '55000'; END IF;
      IF op.created_at < now() - interval '30 minutes' THEN RAISE EXCEPTION 'preview expired; preview again' USING ERRCODE = '55000'; END IF;
      IF coalesce(op.scope->>'requester', '') <> coalesce(op.requested_by_user_id::text, '-') THEN
        RAISE EXCEPTION 'the operation was not previewed by its requester' USING ERRCODE = '42501';
      END IF;

      SELECT u.id, u.full_name, r.name AS role INTO requester FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = op.requested_by_user_id AND u.is_active;
      IF requester IS NULL THEN RAISE EXCEPTION 'requester is not an active user' USING ERRCODE = '42501'; END IF;
      IF op.kind = 'FULL_RESET' AND requester.role <> 'CEO' THEN RAISE EXCEPTION 'a full operational reset is CEO-only' USING ERRCODE = '42501'; END IF;
      IF requester.role <> 'CEO' AND NOT dset_has_permission(requester.id, 'data_management.execute') THEN
        RAISE EXCEPTION 'data_management.execute is required' USING ERRCODE = '42501';
      END IF;

      -- Freeze what the checks read until the deletion commits.
      LOCK TABLE retention_policies, legal_holds IN SHARE MODE;
      IF op.kind IN ('MODULE_RESET','BUSINESS_RESET','FULL_RESET') THEN
        tbls := dset_operation_tables(op.kind, op.scope);
      ELSIF op.kind = 'RETENTION_PURGE' THEN
        tbls := ARRAY(SELECT x.tbl FROM dset_purge_graph(op.scope->>'recordType') x ORDER BY x.ord);
      ELSIF op.kind IN ('PURGE_RECORDS','DOCUMENT_CLEANUP') THEN
        tbls := ARRAY['employee_documents','recycle_bin_items','employee_document_requests'];
      ELSE
        tbls := ARRAY[]::text[];
        PERFORM 1 FROM users WHERE id IN (SELECT (jsonb_array_elements_text(coalesce(op.scope->'userIds', '[]'::jsonb)))::uuid) FOR UPDATE;
      END IF;
      FOREACH t IN ARRAY tbls LOOP EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', t); END LOOP;

      plan := dset_operation_plan(op.kind, op.scope);
      IF dset_plan_hash(plan) <> op.plan_hash THEN RAISE EXCEPTION 'the data changed since the preview; preview again' USING ERRCODE = '40001'; END IF;
      IF jsonb_array_length(plan->'blockers') > 0 THEN
        RAISE EXCEPTION 'blocked: %', plan->'blockers'->>0 USING ERRCODE = '55000';
      END IF;

      IF op.kind IN ('MODULE_RESET','BUSINESS_RESET','FULL_RESET') THEN
        FOREACH t IN ARRAY tbls LOOP
          IF t = ANY(storage_tables) THEN
            EXECUTE format('INSERT INTO data_operation_items (operation_id, storage_key) SELECT $1, storage_key FROM public.%I WHERE storage_key IS NOT NULL ON CONFLICT DO NOTHING', t) USING op.id;
          END IF;
        END LOOP;
        ALTER TABLE governance_audit_log DISABLE TRIGGER USER; touched := touched || 'governance_audit_log'::text;
        IF 'employees' = ANY(tbls) THEN PERFORM dset_annotate_audit(op.id, 'target_employee_id', ARRAY(SELECT id FROM employees)); END IF;
        IF 'employee_contracts' = ANY(tbls) THEN PERFORM dset_annotate_audit(op.id, 'target_contract_id', ARRAY(SELECT id FROM employee_contracts)); END IF;
        FOREACH t IN ARRAY tbls LOOP EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', t); touched := touched || t; END LOOP;
        FOREACH t IN ARRAY tbls LOOP
          EXECUTE format('SELECT md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM public.%I x', t) INTO digest;
          EXECUTE format('DELETE FROM public.%I', t);
          GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
          INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, actor_user_id, actor_name)
            VALUES (op.id, op.kind, t, '*', n, rpad(digest, 64, '0'), requester.id, requester.full_name);
        END LOOP;
        IF op.kind = 'FULL_RESET' THEN
          protected_keep := ARRAY(SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name IN ('CEO','ARCHIVE_SERVICE'));
          keep := ARRAY(SELECT unnest(protected_keep) UNION SELECT actor_user_id FROM governance_audit_log);
          PERFORM dset_annotate_audit(op.id, 'target_user_id', ARRAY(SELECT id FROM users WHERE NOT (id = ANY(keep))));
          -- Configuration kept by the reset forgets who changed it (nullable references only).
          FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col
                      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                     WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass AND c.confdeltype NOT IN ('n','d','c') AND NOT a.attnotnull
                       AND c.connamespace = 'public'::regnamespace AND c.conrelid::regclass::text <> ALL (tbls || ARRAY['users','user_mfa','data_operations','governance_audit_log']) LOOP
            IF NOT (fk.child = ANY(touched)) THEN EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', fk.child); touched := touched || fk.child; END IF;
            EXECUTE format('UPDATE public.%I SET %I = NULL WHERE %I IS NOT NULL AND NOT (%I = ANY($1))', fk.child, fk.col, fk.col, fk.col) USING keep;
          END LOOP;
          DELETE FROM user_mfa WHERE NOT (user_id = ANY(keep));
          DELETE FROM dashboard_preferences WHERE NOT (user_id = ANY(keep));
          UPDATE users SET is_active = false WHERE id = ANY(keep) AND NOT (id = ANY(protected_keep)) AND is_active;
          DELETE FROM users WHERE NOT (id = ANY(keep));
          GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
          INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, actor_user_id, actor_name)
            VALUES (op.id, op.kind, 'users', '*', n, repeat('0', 64), requester.id, requester.full_name);
        END IF;
        FOREACH t IN ARRAY touched LOOP EXECUTE format('ALTER TABLE public.%I ENABLE TRIGGER USER', t); END LOOP;

      ELSIF op.kind = 'RETENTION_PURGE' THEN
        ty := op.scope->>'recordType';
        ids := ARRAY(SELECT (jsonb_array_elements_text(plan->'roots'))::uuid);
        FOR g IN SELECT * FROM dset_purge_graph(ty) LOOP
          IF g.tbl = ANY(storage_tables) THEN
            EXECUTE format('INSERT INTO data_operation_items (operation_id, storage_key) SELECT $2, x.storage_key FROM public.%I x WHERE x.storage_key IS NOT NULL AND x.ctid IN (SELECT p.rid FROM (%s) p(root, rid)) ON CONFLICT DO NOTHING', g.tbl, g.pair_sql)
              USING ids, op.id;
          END IF;
        END LOOP;
        -- One evidence row per purged record (content fingerprint only).
        EXECUTE format('INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, retention_policy_id, actor_user_id, actor_name)
          SELECT $2, ''RETENTION_PURGE'', %L, x.id::text, 1, encode(sha256(convert_to(x::text, ''UTF8'')), ''hex''), $3, $4, $5 FROM public.%I x WHERE x.id = ANY($1)',
          (SELECT x.tbl FROM dset_purge_graph(ty) x ORDER BY x.ord DESC LIMIT 1), (SELECT x.tbl FROM dset_purge_graph(ty) x ORDER BY x.ord DESC LIMIT 1))
          USING ids, op.id, (plan->>'policyId')::uuid, requester.id, requester.full_name;
        IF ty = 'EMPLOYEE_RECORD' THEN
          ALTER TABLE governance_audit_log DISABLE TRIGGER USER; touched := touched || 'governance_audit_log'::text;
          PERFORM dset_annotate_audit(op.id, 'target_employee_id', ids);
          PERFORM dset_annotate_audit(op.id, 'target_contract_id', ARRAY(SELECT id FROM employee_contracts WHERE employee_id = ANY(ids)));
        ELSIF ty = 'EMPLOYEE_CONTRACT' THEN
          ALTER TABLE governance_audit_log DISABLE TRIGGER USER; touched := touched || 'governance_audit_log'::text;
          PERFORM dset_annotate_audit(op.id, 'target_contract_id', ids);
        END IF;
        UPDATE employee_document_requests SET fulfilled_document_id = NULL
         WHERE fulfilled_document_id IN (SELECT id FROM employee_documents WHERE (ty = 'EMPLOYEE_DOCUMENT' AND id = ANY(ids)) OR (ty = 'EMPLOYEE_RECORD' AND employee_id = ANY(ids)));
        FOR g IN SELECT * FROM dset_purge_graph(ty) LOOP
          IF NOT (g.tbl = ANY(touched)) THEN EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER USER', g.tbl); touched := touched || g.tbl; END IF;
        END LOOP;
        -- Break reference cycles inside the purge (for example a gate pass that
        -- points at its own departure photo): clear nullable references
        -- between purged tables, on rows that are about to be deleted.
        FOR fk IN SELECT c.conrelid::regclass::text AS child, a.attname AS col, x.pair_sql
                    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                    JOIN dset_purge_graph(ty) x ON x.tbl = c.conrelid::regclass::text
                   WHERE c.contype = 'f' AND NOT a.attnotnull AND c.connamespace = 'public'::regnamespace
                     AND c.confrelid::regclass::text IN (SELECT y.tbl FROM dset_purge_graph(ty) y) LOOP
          EXECUTE format('UPDATE public.%I x SET %I = NULL WHERE x.%I IS NOT NULL AND x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', fk.child, fk.col, fk.col, fk.pair_sql) USING ids;
        END LOOP;
        FOR g IN SELECT * FROM dset_purge_graph(ty) LOOP
          EXECUTE format('SELECT md5(coalesce(string_agg(x::text, ''|'' ORDER BY x::text), '''')) FROM public.%I x WHERE x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', g.tbl, g.pair_sql)
            INTO digest USING ids;
          EXECUTE format('DELETE FROM public.%I x WHERE x.ctid IN (SELECT p.rid FROM (%s) p(root, rid))', g.tbl, g.pair_sql) USING ids;
          GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
          IF n > 0 THEN
            INSERT INTO purge_evidence (operation_id, operation_kind, entity_type, entity_id, row_count, content_digest, retention_policy_id, actor_user_id, actor_name)
              VALUES (op.id, op.kind, g.tbl, '*', n, rpad(digest, 64, '0'), (plan->>'policyId')::uuid, requester.id, requester.full_name);
          END IF;
        END LOOP;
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
        FOREACH t IN ARRAY ${ARR(ACCOUNT_OWNED)} LOOP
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
    REVOKE EXECUTE ON FUNCTION dset_operation_plan(text, jsonb), dset_operation_execute(uuid) FROM PUBLIC;
  `);
}

export async function down() {
  throw new Error("Data-management hardening is forward-only.");
}
