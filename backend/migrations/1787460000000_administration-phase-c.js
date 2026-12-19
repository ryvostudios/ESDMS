// D-SET V2.1 Phase C: configurable business option lists, site and
// unit-of-measure management, contract types and separation reasons.
//
// Each list is a small table whose `code` is referenced by a plain foreign
// key (ON UPDATE/DELETE RESTRICT), seeded from the CHECK constraint it
// replaces in the same transaction, so every existing value stays valid.
// An option in use can never be deleted (the FK refuses); archiving hides it
// from NEW writes only (trigger), and historical rows keep their value.
// is_system marks options the code depends on: never archived or deleted.
export const shorthands = undefined;

const LISTS = [
  { table: "gate_pass_purposes", ref: ["gate_passes", "purpose"], drop: "gate_passes_purpose_check", seeds: [
    ["INTER_DEPARTMENT_TRANSFER", "Inter-department transfer"], ["REPLACEMENT", "Replacement"], ["WARRANTY", "Warranty"],
    ["REPAIR_RECTIFICATION", "Repair / rectification"], ["REJECT", "Reject"], ["SAMPLE", "Sample"], ["SALES", "Sales"],
    ["RETURNABLE", "Returnable"], ["OTHER", "Other", true]] },
  { table: "vehicle_types", ref: ["vehicles", "vehicle_type"], drop: "vehicles_vehicle_type_check", seeds: [
    ["TRUCK", "Truck"], ["PICKUP", "Pickup"], ["VAN", "Van"], ["CAR", "Car"], ["BUS", "Bus"], ["TRAILER", "Trailer"],
    ["BIKE", "Bike"], ["OTHER", "Other", true]] },
  { table: "driver_types", ref: ["drivers", "driver_type"], drop: "drivers_driver_type_check", seeds: [
    ["COMPANY", "Company", true], ["CONTRACTOR", "Contractor"], ["VENDOR", "Vendor"]] },
  { table: "ipo_cancellation_categories", ref: ["ipos", "cancellation_category"], drop: "ipos_cancellation_category_check", seeds: [
    ["NO_LONGER_REQUIRED", "No longer required"], ["BUDGET_WITHDRAWN", "Budget withdrawn"], ["DUPLICATE", "Duplicate"],
    ["SUPPLIER_UNAVAILABLE", "Supplier unavailable"], ["OTHER", "Other", true]] },
  { table: "receipt_discrepancy_types", ref: ["material_receipt_lines", "discrepancy_type"], drop: "material_receipt_lines_discrepancy_type_check", seeds: [
    ["SHORT", "Short quantity"], ["DAMAGED", "Damaged"], ["WRONG_SPEC", "Wrong specification"], ["REJECTED", "Rejected"]] },
  { table: "demand_exclusion_categories", ref: ["material_demand_line_dispositions", "exclusion_category"], drop: null, seeds: [
    ["OUT_OF_BUDGET", "Out of budget", true], ["NOT_REQUIRED_NOW", "Not required now"], ["ALREADY_AVAILABLE", "Already available"],
    ["DUPLICATE", "Duplicate"], ["OTHER", "Other", true]] },
  { table: "contract_types", ref: ["employee_contracts", "contract_type"], drop: null, seeds: [
    ["PERMANENT", "Permanent"], ["FIXED_TERM", "Fixed term"], ["PROBATION", "Probation"], ["CONTRACTUAL", "Contractual"], ["INTERNSHIP", "Internship"]] },
  { table: "separation_reasons", ref: ["employees", "separation_reason"], drop: null, seeds: [
    ["RESIGNATION", "Resignation"], ["END_OF_CONTRACT", "End of contract"], ["RETIREMENT", "Retirement"],
    ["TERMINATION_FOR_CAUSE", "Termination for cause"], ["REDUNDANCY", "Redundancy"], ["MUTUAL_AGREEMENT", "Mutual agreement"], ["OTHER", "Other", true]] },
];
const q = (s) => `'${s.replace(/'/g, "''")}'`;

export async function up(pgm) {
  const tables = LISTS.map(({ table, ref: [refTable, column], drop, seeds }) => `
    CREATE TABLE ${table} (
      code varchar(40) PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
      label varchar(80) NOT NULL CHECK (length(btrim(label)) > 0),
      sort_order integer NOT NULL DEFAULT 0,
      is_active boolean NOT NULL DEFAULT true,
      is_system boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ${table}_system_active CHECK (NOT is_system OR is_active)
    );
    CREATE UNIQUE INDEX ${table}_label_uniq ON ${table} (lower(label));
    ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;
    INSERT INTO ${table} (code, label, sort_order, is_system) VALUES
      ${seeds.map(([code, label, system], i) => `(${q(code)}, ${q(label)}, ${(i + 1) * 10}, ${Boolean(system)})`).join(",\n      ")};
    ${drop ? `ALTER TABLE ${refTable} DROP CONSTRAINT ${drop};` : ""}
    ${["contract_types", "separation_reasons"].includes(table) ? `ALTER TABLE ${refTable} ADD COLUMN ${column} varchar(40);` : ""}
    ALTER TABLE ${refTable} ADD CONSTRAINT ${refTable}_${column}_option_fk
      FOREIGN KEY (${column}) REFERENCES ${table} (code) ON UPDATE RESTRICT ON DELETE RESTRICT;
    CREATE INDEX ${refTable}_${column}_option_idx ON ${refTable} (${column}) WHERE ${column} IS NOT NULL;
    CREATE TRIGGER ${refTable}_${column}_active_option BEFORE INSERT OR UPDATE OF ${column} ON ${refTable}
      FOR EACH ROW EXECUTE FUNCTION enforce_active_option(${q(table)}, ${q(column)});`).join("\n");

  pgm.sql(`
    -- Archived options are refused for NEW or CHANGED values only.
    CREATE FUNCTION enforce_active_option() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
    DECLARE
      value text := to_jsonb(NEW) ->> TG_ARGV[1];
      active boolean;
    BEGIN
      IF value IS NULL OR (TG_OP = 'UPDATE' AND value IS NOT DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[1])) THEN
        RETURN NEW;
      END IF;
      EXECUTE format('SELECT is_active FROM public.%I WHERE code = $1', TG_ARGV[0]) INTO active USING value;
      IF active IS FALSE THEN
        RAISE EXCEPTION 'option % in % is archived', value, TG_ARGV[0]
          USING ERRCODE = 'check_violation', CONSTRAINT = 'business_option_active';
      END IF;
      RETURN NEW; -- an unknown code is refused by the foreign key
    END $fn$;
    REVOKE EXECUTE ON FUNCTION enforce_active_option() FROM PUBLIC;

    -- The exclusion rule keeps its semantics; its fixed list moves to the FK.
    ALTER TABLE material_demand_line_dispositions DROP CONSTRAINT material_demand_line_dispositions_exclusion_check;
    ALTER TABLE material_demand_line_dispositions ADD CONSTRAINT material_demand_line_dispositions_exclusion_check CHECK (
      ((disposition)::text = 'APPROVED_FOR_PURCHASE' AND exclusion_category IS NULL AND reason IS NULL)
      OR ((disposition)::text = 'EXCLUDED' AND exclusion_category IS NOT NULL
          AND ((exclusion_category)::text <> 'OTHER' OR (reason IS NOT NULL AND length(btrim(reason)) > 0))));

    ${tables}

    -- A contract's type is part of the finalized record.
    CREATE FUNCTION employee_contracts_freeze_type() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
    BEGIN
      IF OLD.status <> 'DRAFT' AND NEW.contract_type IS DISTINCT FROM OLD.contract_type THEN
        RAISE EXCEPTION 'employee_contracts: a finalized contract is immutable except for its lifecycle status';
      END IF;
      RETURN NEW;
    END $fn$;
    REVOKE EXECUTE ON FUNCTION employee_contracts_freeze_type() FROM PUBLIC;
    CREATE TRIGGER employee_contracts_freeze_type BEFORE UPDATE OF contract_type ON employee_contracts
      FOR EACH ROW EXECUTE FUNCTION employee_contracts_freeze_type();

    -- A separation reason belongs only to a separated employee.
    ALTER TABLE employees ADD CONSTRAINT employees_separation_reason_status
      CHECK (separation_reason IS NULL OR status IN ('RESIGNED', 'TERMINATED'));

    DO $$ DECLARE previous_check text; BEGIN
      SELECT pg_get_constraintdef(oid) INTO previous_check FROM pg_constraint
        WHERE conrelid = 'governance_audit_log'::regclass AND conname = 'governance_audit_log_action_check';
      ALTER TABLE governance_audit_log DROP CONSTRAINT governance_audit_log_action_check;
      EXECUTE 'ALTER TABLE governance_audit_log ADD CONSTRAINT governance_audit_log_action_check CHECK (' ||
        substring(previous_check from 7) ||
        ' OR action IN (''BUSINESS_OPTION_CHANGED''))';
    END $$;

    INSERT INTO permissions (code, description, display_name, category) VALUES
      ('sites.manage', 'Create, rename, archive, restore and delete unused sites.', 'Manage Sites', 'System Administration'),
      ('business_options.manage', 'Configure business option lists (gate pass purposes, vehicle and driver types, cancellation, discrepancy and exclusion categories, contract types, separation reasons).', 'Manage Option Lists', 'System Administration'),
      ('units_of_measure.manage', 'Create, rename, archive, restore and delete unused units of measure.', 'Manage Units of Measure', 'System Administration')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('sites.manage','business_options.manage','units_of_measure.manage')
       WHERE r.name = 'CEO' ON CONFLICT DO NOTHING;
    INSERT INTO permission_bundle_permissions (bundle_id, permission_id)
      SELECT b.id, p.id FROM permission_bundles b JOIN permissions p ON p.code IN ('sites.manage','business_options.manage','units_of_measure.manage')
       WHERE b.code = 'ADMIN_CONFIGURATION' ON CONFLICT DO NOTHING;
  `);
}

export async function down() {
  throw new Error("Administration Phase C is forward-only.");
}

