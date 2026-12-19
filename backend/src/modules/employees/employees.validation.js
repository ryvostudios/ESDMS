import { z } from "zod";
import { optionalQueryValue } from "../../shared/http/query-validation.js";
import { optionCode } from "../../shared/http/option-code.js";

const EMPLOYEE_CODE = z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/, "Invalid employee ID format.");
const EMPLOYMENT_STATUSES = ["ACTIVE", "INACTIVE", "RESIGNED", "TERMINATED"];

export const duplicateCheckSchema = z.object({
  fullLegalName: z.string().trim().min(1).max(150),
  siteId: z.string().uuid(),
  cnic: z.string().trim().max(20).optional(),
  mobile: z.string().trim().max(30).optional(),
  personalEmail: z.string().trim().email().optional(),
});

export const createEmployeeSchema = z.object({
  employeeCode: EMPLOYEE_CODE,
  fullLegalName: z.string().trim().min(1).max(150),
  siteId: z.string().uuid().optional(),
  joiningDate: z.string().date(),
  departmentId: z.string().uuid().optional().nullable(),
  positionId: z.string().uuid().optional().nullable(),
  employmentTypeId: z.string().uuid().optional().nullable(),
  rotationPolicyId: z.string().uuid().optional().nullable(),
  reportingManagerEmployeeId: z.string().uuid().optional().nullable(),
  cnic: z.string().trim().max(20).optional(),
  mobile: z.string().trim().max(30).optional(),
  personalEmail: z.string().trim().email().optional(),
  confirmDuplicateOverride: z.boolean().optional(),
});

export const updateEmployeeSchema = z.object({
  fullLegalName: z.string().trim().min(1).max(150).optional(),
  // V2.1: Employee IDs change only through the audited Change Employee ID
  // operation (reason, revision check, step-up), never as a profile edit.
  employeeCode: z.any().refine((value) => value === undefined, "Use Change Employee ID to change an Employee ID.").optional(),
});

export const changeEmployeeIdSchema = z.object({
  newEmployeeId: EMPLOYEE_CODE,
  reason: z.string().trim().min(5).max(500),
  revision: z.number().int().positive(),
});

const PERMANENT_OFFBOARDING_STATUSES = ["RESIGNED", "TERMINATED"];

export const changeStatusSchema = z
  .object({
    status: z.enum(EMPLOYMENT_STATUSES),
    reason: z.string().trim().max(500).optional(),
    // V2.1 Phase C: configurable separation reason, only for a separation.
    separationReason: optionCode().optional(),
  })
  .refine((data) => !data.separationReason || PERMANENT_OFFBOARDING_STATUSES.includes(data.status), {
    message: "A separation reason applies only to a resignation or termination.", path: ["separationReason"],
  })
  .refine(
    (data) => !PERMANENT_OFFBOARDING_STATUSES.includes(data.status) || (data.reason && data.reason.trim().length >= 3),
    { message: "A reason of at least 3 characters is required for this status change.", path: ["reason"] },
  );

export const createAssignmentSchema = z.object({
  siteId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional().nullable(),
  positionId: z.string().uuid().optional().nullable(),
  employmentTypeId: z.string().uuid().optional().nullable(),
  rotationPolicyId: z.string().uuid().optional().nullable(),
  reportingManagerEmployeeId: z.string().uuid().optional().nullable(),
  effectiveDate: z.string().date(),
  reason: z.string().trim().max(500).optional(),
});

// V2.1 Phase D: correct the CURRENT assignment in place (same site), or
// reverse a mistaken latest transfer.
export const correctAssignmentSchema = z.object({
  departmentId: z.string().uuid().nullable().optional(),
  positionId: z.string().uuid().nullable().optional(),
  employmentTypeId: z.string().uuid().nullable().optional(),
  rotationPolicyId: z.string().uuid().nullable().optional(),
  reportingManagerEmployeeId: z.string().uuid().nullable().optional(),
  effectiveDate: z.string().date().optional(),
  reason: z.string().trim().min(5).max(500),
}).strict();
export const reverseTransferSchema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

export const bulkEmployeesSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("status"), employeeIds: z.array(z.string().uuid()).min(1).max(200),
    status: z.enum(EMPLOYMENT_STATUSES), reason: z.string().trim().min(3).max(500), separationReason: optionCode().optional(), apply: z.boolean().default(false),
  }).strict().refine((v) => !v.separationReason || PERMANENT_OFFBOARDING_STATUSES.includes(v.status), { message: "A separation reason applies only to a resignation or termination.", path: ["separationReason"] }),
  z.object({
    action: z.literal("transfer"), employeeIds: z.array(z.string().uuid()).min(1).max(200),
    departmentId: z.string().uuid().nullable().optional(), positionId: z.string().uuid().nullable().optional(),
    effectiveDate: z.string().date(), reason: z.string().trim().min(3).max(500), apply: z.boolean().default(false),
  }).strict(),
]);

export const linkExistingUserSchema = z.object({
  userId: z.string().uuid(),
});

export const createLoginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(12, "Password must be at least 12 characters.").optional(),
});

export const listQuerySchema = z.object({
  siteId: optionalQueryValue(z.string().uuid()),
  status: optionalQueryValue(z.enum(EMPLOYMENT_STATUSES)),
  departmentId: optionalQueryValue(z.string().uuid()),
  positionId: optionalQueryValue(z.string().uuid()),
  search: optionalQueryValue(z.string().trim().max(150)),
  page: optionalQueryValue(z.coerce.number().int().min(1)).default(1),
  pageSize: optionalQueryValue(z.coerce.number().int().min(1).max(100)).default(25),
}).strict();
