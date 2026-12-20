import { z } from "zod";
import { PROTECTED_ROLES } from "./users.authorization.js";

// Protected roles (CEO) are not even a valid value here: they are created only
// through their dedicated bootstrap/approval paths.
const assignableRole = z.string().trim().min(2).max(60).refine((role) => !PROTECTED_ROLES.has(role), "Role is not assignable.");

// No `password` field: governance-created accounts always get a
// server-generated temporary password (ESDMS-001) — the creator never
// establishes a permanent shared credential through this endpoint.
export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  fullName: z.string().trim().min(2).max(150),
  role: assignableRole,
  siteId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional().nullable(),
});

export const changeRoleSchema = z.object({
  role: assignableRole,
});

// V2.1 Phase B: optional delegation window (ISO 8601 with offset).
const delegationWindow = {
  startsAt: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
};

export const permissionOverrideSchema = z.object({
  effect: z.enum(["GRANT", "DENY"]),
  reason: z.string().trim().max(500).optional(),
  ...delegationWindow,
});

export const bundleAssignmentSchema = z.object(delegationWindow);

export const accountDetailsSchema = z.object({
  fullName: z.string().trim().min(2).max(150).optional(),
  departmentId: z.string().uuid().nullable().optional(),
  siteId: z.string().uuid().optional(),
  reason: z.string().trim().min(5).max(500),
}).strict().refine((v) => v.fullName !== undefined || v.departmentId !== undefined || v.siteId !== undefined, { message: "Nothing to change." });

export const accountActionReasonSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const changeEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  reason: z.string().trim().min(5).max(500),
});

export const revokeSessionsSchema = z.object({ reason: z.string().trim().min(5).max(500) });

// Format only: the service resolves the code against permission_bundles, so a
// bundle added by a migration is assignable without a code change here.
export const capabilityBundleCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{1,59}$/, "Unknown capability bundle.");
