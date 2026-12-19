# AGENTS.md

# E-Set Digital Management System
## Instructions for AI-Assisted Development

This file defines mandatory rules for AI coding agents working on the E-Set Digital Management System.

These instructions apply to the entire repository unless a more specific documented rule exists for a particular module.

---

## 1. Core Principle

Do not treat chat history as the authoritative source for exact implementation details.

Before making substantial changes, inspect the current repository.

The current codebase, database migrations, configuration and repository documentation are the primary technical source of truth.

Never assume that remembered code, filenames, routes, database columns, APIs or dependency versions still exist unchanged.

---

## 2. Read Before Changing

Before substantial implementation, inspect the relevant current files.

Depending on the task, this may include:

- `README.md`
- `AGENTS.md`
- `docs/ARCHITECTURE.md`
- `docs/SECURITY.md`
- `docs/MODULES.md`
- `docs/DECISIONS.md`
- relevant module specification
- relevant source files
- database schema and migrations
- tests
- configuration files

Do not change business workflow based only on assumptions.

If a requirement is uncertain, identify the uncertainty instead of silently inventing company policy.

---

## 3. Priority Order

When technical concerns conflict, prioritize:

1. Security
2. Data integrity
3. Authorization and isolation
4. Maintainability
5. Module independence
6. Auditability
7. Reliability
8. Testing
9. Simple user experience
10. Development speed

Development speed must never justify weakening security or data integrity.

---

## 4. Work in Small Changes

Do not attempt to build an entire module in one large change.

Break implementation into small, understandable and testable steps.

For each meaningful change:

1. inspect the current implementation,
2. understand the requirement,
3. identify affected components,
4. consider security implications,
5. implement the smallest justified change,
6. test it,
7. review the diff,
8. update documentation when necessary,
9. create a clean Git checkpoint when appropriate.

Avoid unrelated refactoring during focused changes.

---

## 5. Never Disable Security to Fix a Bug

Do not solve development problems by:

- bypassing authentication,
- bypassing authorization,
- disabling validation,
- allowing unrestricted CORS,
- making private storage public,
- committing credentials,
- exposing internal stack traces,
- granting unnecessary database privileges,
- accepting arbitrary uploads,
- weakening security middleware.

Diagnose the actual problem and fix its cause.

---

## 6. Secrets

Never commit:

- passwords,
- database credentials,
- JWT/session secrets,
- API keys,
- access tokens,
- refresh tokens,
- private keys,
- storage credentials,
- production `.env` files,
- sensitive QR/token values,
- real company database dumps.

Secrets belong in ignored environment files or approved secret-management systems.

`.env.example` files may contain variable names and safe placeholders only.

Frontend environment variables must never contain server secrets.

---

## 7. Backend Is the Security Boundary

Frontend visibility is not authorization.

Sensitive permissions and business rules must always be enforced server-side.

Never rely only on:

- hidden buttons,
- disabled controls,
- frontend route guards,
- frontend validation,
- client-provided status values.

Every protected backend operation must verify the authenticated user and required authorization.

---

## 8. Input Validation

Treat all external input as untrusted.

Validate relevant input on the backend, including:

- request bodies,
- URL parameters,
- query parameters,
- IDs,
- statuses,
- dates,
- pagination values,
- odometer readings,
- remarks,
- filenames,
- MIME types,
- uploaded files,
- search/filter values.

Frontend validation may improve user experience but never replaces backend validation.

---

## 9. Error Handling

Do not expose sensitive internal information to end users.

Production API responses must not reveal:

- stack traces,
- SQL errors,
- database structure,
- internal filesystem paths,
- credentials,
- secret configuration.

Use centralized backend error handling.

Log only information appropriate for secure diagnostics.

---

## 10. Dependencies

Before adding a dependency:

1. determine whether existing platform functionality already solves the problem,
2. explain why the dependency is required,
3. prefer established and maintained packages,
4. consider security and maintenance implications,
5. avoid unnecessary dependencies.

Do not change package versions randomly to make an error disappear.

---

## 11. Module Boundaries

Business-specific logic belongs inside its module.

Expected structure:

```text
backend/src/modules/<module>/
frontend/src/modules/<module>/
```

Shared, cross-module code (auth, HTTP helpers, storage, notifications,
error handling) lives under `backend/src/shared/` and `frontend/src/shared/`
or `frontend/src/core/` — never duplicated per module. See
`docs/MODULES.md` for the current module list and status.

---

## 12. Component Registration and Module Independence (mandatory)

ESDMS is a modular monolith of independently manageable components. This is
permanent; see `docs/v2/MODULE_REGISTRY.md`.

- **Register every module.** Each business module has a trusted manifest
  (`<name>.module.js`) imported by `backend/src/shared/modules/module-registry.js`.
  It declares id, dependencies, API prefixes, permission prefixes,
  navigation, configuration areas, reports, notification entity types and
  in-progress work.
- **Gate every route.** Mount every business route as
  `app.use(prefix, moduleGate(id), router)`. Never mount business routes
  without a gate, and never check module state only in the frontend.
- **Own your permissions.** Every permission code belongs to exactly one
  module, through its permission prefix. `test/module-lifecycle.test.js`
  enforces both this rule and the gating rule.
- **Disabling never deletes.** Turning a module off must never delete its
  tables, records, documents or configuration. Queued background jobs of an
  unavailable module wait; they are not voided.
- **Declare real dependencies, and nothing more.** Don't make a module depend
  on another for convenience. Disabling one module must not affect unrelated
  modules.
- **Cross-module interaction** goes through defined service/repository
  interfaces. Never write another module's internal tables directly.
- **Module definitions are code.** Never load module definitions, executable
  code or plugins from the database or the administration UI. Only lifecycle
  state is data.
- **Protected platform components** stay on: authentication, access
  governance, organization, system administration and notifications.


## 13. V2 audit continuation and safe release

Read `docs/v2/CURRENT_STATUS.md` before resuming. Independent findings and
recovery evidence live in `PHASE9_SECURITY.md` and `PHASE9_RECOVERY.md`. Use
`COMPONENT_DEVELOPMENT.md` for new components. Add new forward-only migrations;
never change migrations during a running complete regression suite.

MFA enrollment requires password step-up and must not overwrite concurrently
enabled factors. Recovery rechecks the target’s current protected role.
Recovery-point status, warnings and retention share the trusted predicate in
`modules/backup/recovery-point.js`. Incomplete packages never establish recovery.

X-07 blocks push, PR, merge and deployment until separately cleared. No comment
marker such as `[skip render]` substitutes for verified deployment settings.
Company Mail/Calendar/Company Files remain separately authorized future work.

## 14. Administrative lifecycle standard (mandatory, V2.1)

Every new business entity ships with its complete applicable administrative
lifecycle in the graphical interface. Authorized personnel must be able to
create, edit, correct, configure, archive, restore and delete eligible records
without developer intervention, scripts or direct database access.

- **Decide every operation explicitly.** For each new entity, record in
  `docs/INVERSE_ACTION_AUDIT.md` which of create, view, edit, correct, amend,
  replace, reverse, deactivate/archive, restore, delete (recoverable),
  permanent purge, import, export and bulk apply, and how each is offered.
- **A restricted operation needs a written reason.** "Not built yet" is not a
  reason. Name the specific technical, legal or business-integrity
  justification (for example: finalized financial record, signed or issued
  document, append-only audit evidence, referenced by history) and the safe
  alternative (reversal, amendment, supersession, archive).
- **Prefer recoverable deletion.** Mistakes are withdrawn into the Recycle
  Bin and restored from it. Permanent purge only ever follows an approved
  retention policy, with no legal hold and no blocking dependency, and leaves
  protected evidence.
- **Enforce on the server and in the database.** Every operation checks
  permission and record scope in the backend; invariants that must hold under
  concurrency (uniqueness, last active CEO, protected identities) are database
  constraints with concurrency tests, not application-only checks.
- **Audit and confirm.** Consequential operations require confirmation in the
  UI, a reason where the change alters meaning or history, step-up where the
  operation is security-sensitive, and a governance audit record.
- **Bulk and import follow one pattern.** Preview first (same checks, nothing
  saved), then either all rows in one transaction or the normal single-record
  operation per row with a per-row result. Imports create only; unique indexes
  are the final arbiter.
- **Permanent deletion lives in the database.** The API never holds owner
  credentials; any new permanent-deletion scope is added to the
  `dset_operation_*` SECURITY DEFINER functions (with retention, legal-hold,
  backup and authority checks) and never as an ad-hoc DELETE in application
  code. Database first, then storage.
- **Keep the boundaries.** Administrative authority never implies
  confidential HR/financial data access; never add unrestricted SQL, arbitrary
  table editing or secrets access to the administration UI; never affect the
  Permit System.
