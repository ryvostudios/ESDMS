import { EXPECTED_MIGRATION } from "./schema-compatibility.js";

export const EXPECTED_RUNTIME_PROVISIONING = EXPECTED_MIGRATION;

const BOUNDARY_QUERY = `WITH
runtime_role AS (
  SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin
  FROM pg_roles
  WHERE rolname = 'esdms_runtime'
),
standard_critical_tables(table_name) AS (
  VALUES
    ('users'), ('roles'), ('sites'), ('employees'), ('employment_assignments'),
    ('departments'), ('permissions'), ('role_permissions'),
    ('user_permission_overrides'), ('drivers'), ('vehicles')
),
dml_privileges(privilege_type) AS (
  VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')
),
expected_critical_privileges(table_name, privilege_type) AS (
  SELECT t.table_name, p.privilege_type
  FROM standard_critical_tables t CROSS JOIN dml_privileges p
  UNION ALL VALUES
    ('cloud_storage_connections', 'SELECT'), ('cloud_storage_connections', 'UPDATE'),
    ('cloud_storage_active', 'SELECT'), ('cloud_storage_active', 'UPDATE'),
    ('cloud_storage_oauth_states', 'SELECT'), ('cloud_storage_oauth_states', 'INSERT'), ('cloud_storage_oauth_states', 'DELETE'),
    ('cloud_storage_objects', 'SELECT'), ('cloud_storage_objects', 'INSERT'), ('cloud_storage_objects', 'UPDATE'),
    ('module_states', 'SELECT'), ('module_states', 'INSERT'), ('module_states', 'UPDATE'),
    ('it_authority_requests', 'SELECT'), ('it_authority_requests', 'INSERT'), ('it_authority_requests', 'UPDATE'),
    ('password_recovery_tokens', 'SELECT'), ('password_recovery_tokens', 'INSERT'), ('password_recovery_tokens', 'UPDATE'),
    ('attendance_policies', 'SELECT'), ('attendance_policies', 'INSERT'), ('attendance_policies', 'UPDATE'),
    ('attendance_statuses', 'SELECT'), ('attendance_statuses', 'INSERT'), ('attendance_statuses', 'UPDATE'),
    ('attendance_eligibility', 'SELECT'), ('attendance_eligibility', 'INSERT'), ('attendance_eligibility', 'UPDATE'),
    ('public_holidays', 'SELECT'), ('public_holidays', 'INSERT'), ('public_holidays', 'UPDATE'),
    ('attendance_sessions', 'SELECT'), ('attendance_sessions', 'INSERT'), ('attendance_sessions', 'UPDATE'),
    ('attendance_records', 'SELECT'), ('attendance_records', 'INSERT'), ('attendance_records', 'UPDATE'),
    ('attendance_correction_requests', 'SELECT'), ('attendance_correction_requests', 'INSERT'), ('attendance_correction_requests', 'UPDATE'),
    ('attendance_correction_attachments', 'SELECT'), ('attendance_correction_attachments', 'INSERT'), ('attendance_correction_attachments', 'UPDATE'),
    ('recycle_bin_items', 'SELECT'), ('recycle_bin_items', 'INSERT'), ('recycle_bin_items', 'UPDATE'),
    ('retention_policies', 'SELECT'), ('retention_policies', 'INSERT'), ('retention_policies', 'UPDATE'),
    ('legal_holds', 'SELECT'), ('legal_holds', 'INSERT'), ('legal_holds', 'UPDATE'),
    ('data_operations', 'SELECT'), ('data_operations', 'INSERT'), ('data_operations', 'UPDATE'),
    ('data_operation_items', 'SELECT'), ('data_operation_items', 'UPDATE'),
    ('purge_evidence', 'SELECT'),
    ('gate_pass_purposes', 'SELECT'), ('gate_pass_purposes', 'INSERT'), ('gate_pass_purposes', 'UPDATE'), ('gate_pass_purposes', 'DELETE'),
    ('vehicle_types', 'SELECT'), ('vehicle_types', 'INSERT'), ('vehicle_types', 'UPDATE'), ('vehicle_types', 'DELETE'),
    ('driver_types', 'SELECT'), ('driver_types', 'INSERT'), ('driver_types', 'UPDATE'), ('driver_types', 'DELETE'),
    ('ipo_cancellation_categories', 'SELECT'), ('ipo_cancellation_categories', 'INSERT'), ('ipo_cancellation_categories', 'UPDATE'), ('ipo_cancellation_categories', 'DELETE'),
    ('receipt_discrepancy_types', 'SELECT'), ('receipt_discrepancy_types', 'INSERT'), ('receipt_discrepancy_types', 'UPDATE'), ('receipt_discrepancy_types', 'DELETE'),
    ('demand_exclusion_categories', 'SELECT'), ('demand_exclusion_categories', 'INSERT'), ('demand_exclusion_categories', 'UPDATE'), ('demand_exclusion_categories', 'DELETE'),
    ('contract_types', 'SELECT'), ('contract_types', 'INSERT'), ('contract_types', 'UPDATE'), ('contract_types', 'DELETE'),
    ('separation_reasons', 'SELECT'), ('separation_reasons', 'INSERT'), ('separation_reasons', 'UPDATE'), ('separation_reasons', 'DELETE'),
    ('attendance_amendments', 'SELECT'), ('attendance_amendments', 'INSERT'), ('attendance_amendments', 'UPDATE'),
    ('attendance_events', 'SELECT'), ('attendance_events', 'INSERT'), ('attendance_events', 'UPDATE'),
    ('rotation_policy_versions', 'SELECT'), ('rotation_policy_versions', 'INSERT'), ('rotation_policy_versions', 'UPDATE'),
    ('rotation_enrollments', 'SELECT'), ('rotation_enrollments', 'INSERT'), ('rotation_enrollments', 'UPDATE'),
    ('leave_type_versions', 'SELECT'), ('leave_type_versions', 'INSERT'), ('leave_type_versions', 'UPDATE'),
    ('entitlement_adjustments', 'SELECT'), ('entitlement_adjustments', 'INSERT'), ('entitlement_adjustments', 'UPDATE'),
    ('entitlement_lots', 'SELECT'), ('entitlement_lots', 'INSERT'), ('entitlement_lots', 'UPDATE'),
    ('entitlement_allocations', 'SELECT'), ('entitlement_allocations', 'INSERT'), ('entitlement_allocations', 'UPDATE'),
    ('leave_request_messages', 'SELECT'), ('leave_request_messages', 'INSERT'), ('leave_request_messages', 'UPDATE'),
    ('leave_request_attachments', 'SELECT'), ('leave_request_attachments', 'INSERT'), ('leave_request_attachments', 'UPDATE'),
    ('module_event_cursors', 'SELECT'), ('module_event_cursors', 'INSERT'), ('module_event_cursors', 'UPDATE'),
    ('entitlement_settings', 'SELECT'), ('entitlement_settings', 'INSERT'), ('entitlement_settings', 'UPDATE'),
    ('dashboard_preferences', 'SELECT'), ('dashboard_preferences', 'INSERT'), ('dashboard_preferences', 'UPDATE'),
    ('dashboard_settings', 'SELECT'), ('dashboard_settings', 'INSERT'), ('dashboard_settings', 'UPDATE'),
    ('staffing_thresholds', 'SELECT'), ('staffing_thresholds', 'INSERT'), ('staffing_thresholds', 'UPDATE'),
    ('notification_reads', 'SELECT'), ('notification_reads', 'INSERT'), ('notification_reads', 'UPDATE'),
    ('notification_preferences', 'SELECT'), ('notification_preferences', 'INSERT'), ('notification_preferences', 'UPDATE'),
    ('notification_defaults', 'SELECT'), ('notification_defaults', 'INSERT'), ('notification_defaults', 'UPDATE'),
    ('notification_template_versions', 'SELECT'), ('notification_template_versions', 'INSERT'),
    ('help_article_versions', 'SELECT'), ('help_article_versions', 'INSERT'),
    ('push_subscriptions', 'SELECT'), ('push_subscriptions', 'INSERT'), ('push_subscriptions', 'UPDATE'),
    ('job_runs', 'SELECT'), ('job_runs', 'INSERT'), ('job_runs', 'UPDATE'),
    ('announcements', 'SELECT'), ('announcements', 'INSERT'), ('announcements', 'UPDATE'),
    ('report_exports', 'SELECT'), ('report_exports', 'INSERT'), ('report_exports', 'UPDATE'),
    ('report_saved_configs', 'SELECT'), ('report_saved_configs', 'INSERT'), ('report_saved_configs', 'UPDATE'),
    ('job_schedules', 'SELECT'), ('job_schedules', 'INSERT'), ('job_schedules', 'UPDATE'),
    ('scheduler_nonces', 'SELECT'), ('scheduler_nonces', 'INSERT'), ('scheduler_nonces', 'UPDATE'),
    ('backup_settings', 'SELECT'), ('backup_settings', 'INSERT'), ('backup_settings', 'UPDATE'),
    ('backup_destinations', 'SELECT'), ('backup_destinations', 'INSERT'), ('backup_destinations', 'UPDATE'),
    ('backup_runs', 'SELECT'), ('backup_runs', 'INSERT'), ('backup_runs', 'UPDATE'),
    ('backup_uploads', 'SELECT'), ('backup_uploads', 'INSERT'), ('backup_uploads', 'UPDATE'),
    ('user_mfa', 'SELECT'), ('user_mfa', 'INSERT'), ('user_mfa', 'UPDATE'), ('user_mfa', 'DELETE'),
    ('cms_settings', 'SELECT'),
    ('cms_settings', 'UPDATE'),
    ('permission_bundles', 'SELECT'),
    ('permission_bundle_permissions', 'SELECT'),
    ('user_permission_bundle_assignments', 'SELECT'),
    ('user_permission_bundle_assignments', 'INSERT'),
    ('user_permission_bundle_assignments', 'DELETE')
),
all_table_privileges(privilege_type) AS (
  VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')
),
public_relations AS (
  SELECT c.oid, c.relname, c.relrowsecurity, c.relowner
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
),
runtime_accessible_tables AS (
  SELECT DISTINCT r.oid, r.relname, r.relrowsecurity
  FROM public_relations r
  CROSS JOIN runtime_role rr
  CROSS JOIN dml_privileges p
  WHERE r.relname <> 'pgmigrations'
    AND has_table_privilege(rr.oid, r.oid, p.privilege_type)
),
expected_functions(function_name, identity_arguments) AS (
  VALUES
    ('esdms_schema_migration_state', 'expected_name text'),
    ('esdms_runtime_provisioning_version', ''),
    ('dset_operation_plan', 'p_kind text, p_scope jsonb'),
    ('dset_operation_execute', 'p_operation uuid'),
    ('dset_plan_hash', 'p_plan jsonb')
),
public_functions AS (
  SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS identity_arguments, p.proowner
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind <> 'p'
)
SELECT
  current_user AS active_database_role,
  (SELECT count(*) = 1 FROM runtime_role) AS runtime_role_exists,
  COALESCE((
    SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    FROM runtime_role
  ), false) AS runtime_role_attributes_safe,
  NOT EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN runtime_role rr ON rr.oid = m.member
  ) AS runtime_role_has_no_memberships,
  COALESCE((
    SELECT has_schema_privilege(rr.oid, 'public', 'USAGE')
       AND NOT has_schema_privilege(rr.oid, 'public', 'CREATE')
    FROM runtime_role rr
  ), false) AS runtime_schema_boundary_valid,
  (SELECT count(*) = 1 FROM runtime_role rr)
    AND NOT EXISTS (
      SELECT 1
      FROM expected_critical_privileges e
      LEFT JOIN public_relations r ON r.relname = e.table_name
      CROSS JOIN runtime_role rr
      WHERE r.oid IS NULL OR NOT has_table_privilege(rr.oid, r.oid, e.privilege_type)
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public_relations r
      CROSS JOIN all_table_privileges p
      CROSS JOIN runtime_role rr
      WHERE r.relname IN (SELECT table_name FROM expected_critical_privileges)
        AND has_table_privilege(rr.oid, r.oid, p.privilege_type)
        AND NOT EXISTS (
          SELECT 1 FROM expected_critical_privileges e
          WHERE e.table_name = r.relname AND e.privilege_type = p.privilege_type
        )
    ) AS critical_table_privileges_valid,
  NOT EXISTS (
    SELECT 1
    FROM public_relations r
    CROSS JOIN all_table_privileges p
    CROSS JOIN runtime_role rr
    WHERE r.relname = 'pgmigrations'
      AND has_table_privilege(rr.oid, r.oid, p.privilege_type)
  ) AS pgmigrations_boundary_valid,
  NOT EXISTS (
    SELECT 1
    FROM runtime_accessible_tables t
    WHERE NOT t.relrowsecurity
       OR NOT EXISTS (
         SELECT 1 FROM pg_policies p
         WHERE p.schemaname = 'public'
           AND p.tablename = t.relname
           AND p.policyname = 'esdms_runtime_access'
           AND p.permissive = 'PERMISSIVE'
           AND p.roles = ARRAY['esdms_runtime']::name[]
           AND p.cmd = 'ALL'
           AND p.qual = 'true'
           AND p.with_check = 'true'
       )
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'pgmigrations'
      AND policyname = 'esdms_runtime_access'
  ) AS runtime_rls_boundary_valid,
  NOT EXISTS (
    SELECT 1
    FROM pg_class c CROSS JOIN runtime_role rr
    WHERE c.relowner = rr.oid
    UNION ALL
    SELECT 1
    FROM pg_proc p CROSS JOIN runtime_role rr
    WHERE p.proowner = rr.oid
    UNION ALL
    SELECT 1
    FROM pg_namespace n CROSS JOIN runtime_role rr
    WHERE n.nspowner = rr.oid
    UNION ALL
    SELECT 1
    FROM pg_database d CROSS JOIN runtime_role rr
    WHERE d.datdba = rr.oid
  ) AS runtime_owns_no_database_objects,
  NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN runtime_role rr
    CROSS JOIN (VALUES ('USAGE'), ('SELECT'), ('UPDATE')) p(privilege_type)
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND has_sequence_privilege(rr.oid, c.oid, p.privilege_type)
  ) AS runtime_sequence_boundary_valid,
  (SELECT count(*) = 1 FROM runtime_role)
    AND NOT EXISTS (
      SELECT 1
      FROM expected_functions e
      WHERE NOT EXISTS (
        SELECT 1
        FROM public_functions f CROSS JOIN runtime_role rr
        WHERE f.proname = e.function_name
          AND f.identity_arguments = e.identity_arguments
          AND has_function_privilege(rr.oid, f.oid, 'EXECUTE')
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public_functions f CROSS JOIN runtime_role rr
      WHERE has_function_privilege(rr.oid, f.oid, 'EXECUTE')
        AND NOT EXISTS (
          SELECT 1 FROM expected_functions e
          WHERE e.function_name = f.proname AND e.identity_arguments = f.identity_arguments
        )
    ) AS runtime_function_boundary_valid,
  to_regprocedure('public.esdms_runtime_provisioning_version()') IS NOT NULL
    AS provisioning_marker_present`;

export async function inspectRuntimeCompatibility(executor, { requireRuntimeRole = false } = {}) {
  const result = await executor.query(BOUNDARY_QUERY);
  const state = result.rows[0];
  let actualRuntimeProvisioning = null;

  if (state.provisioning_marker_present) {
    try {
      const marker = await executor.query(
        "SELECT public.esdms_runtime_provisioning_version() AS provisioning_version",
      );
      actualRuntimeProvisioning = marker.rows[0]?.provisioning_version || null;
    } catch {
      // Missing EXECUTE is itself a failed serving contract. Keep the native
      // database error out of the readiness response and report incompatibility.
    }
  }

  const checks = {
    activeRuntimeRole: !requireRuntimeRole || state.active_database_role === "esdms_runtime",
    runtimeRoleExists: state.runtime_role_exists,
    runtimeRoleAttributesSafe: state.runtime_role_attributes_safe,
    runtimeRoleHasNoMemberships: state.runtime_role_has_no_memberships,
    runtimeSchemaBoundaryValid: state.runtime_schema_boundary_valid,
    criticalTablePrivilegesValid: state.critical_table_privileges_valid,
    pgmigrationsBoundaryValid: state.pgmigrations_boundary_valid,
    runtimeRlsBoundaryValid: state.runtime_rls_boundary_valid,
    runtimeOwnsNoDatabaseObjects: state.runtime_owns_no_database_objects,
    runtimeSequenceBoundaryValid: state.runtime_sequence_boundary_valid,
    runtimeFunctionBoundaryValid: state.runtime_function_boundary_valid,
    provisioningVersionCurrent: actualRuntimeProvisioning === EXPECTED_RUNTIME_PROVISIONING,
  };

  return {
    expectedRuntimeProvisioning: EXPECTED_RUNTIME_PROVISIONING,
    actualRuntimeProvisioning,
    runtimeProvisioningCompatible: Object.values(checks).every(Boolean),
    checks,
  };
}
