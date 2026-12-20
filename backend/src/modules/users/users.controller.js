import { asyncHandler } from "../../shared/http/async-handler.js";
import { ValidationError } from "../../shared/errors/app-error.js";
import * as service from "./users.service.js";
import { createUserSchema, changeRoleSchema, permissionOverrideSchema, capabilityBundleCodeSchema, revokeSessionsSchema, bundleAssignmentSchema, accountActionReasonSchema, changeEmailSchema, accountDetailsSchema } from "./users.validation.js";

function parseBody(schema, body) {
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new ValidationError("Invalid request.", parsed.error.flatten());
  }

  return parsed.data;
}

function toUserDto(row) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    isActive: row.is_active,
    siteId: row.site_id,
    departmentId: row.department_id,
    createdAt: row.created_at,
  };
}

export const create = asyncHandler(async (req, res) => {
  const input = parseBody(createUserSchema, req.body);
  const created = await service.createUser(req.user, input);

  // temporaryPassword is shown exactly once, in this response only — never
  // logged, never retrievable again (ESDMS-001).
  res.status(201).json({
    success: true,
    data: { ...toUserDto({ ...created, role: input.role }), temporaryPassword: created.temporaryPassword },
  });
});

export const delegations = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store").json({ success: true, data: await service.listDelegations(req.user) });
});

export const list = asyncHandler(async (req, res) => {
  const rows = await service.listUsers(req.user);
  res.status(200).json({ success: true, data: rows.map(toUserDto) });
});

export const getOne = asyncHandler(async (req, res) => {
  const target = await service.getUser(req.user, req.params.id);
  res.status(200).json({ success: true, data: toUserDto(target) });
});

export const changeRole = asyncHandler(async (req, res) => {
  const input = parseBody(changeRoleSchema, req.body);
  const result = await service.changeUserRole(req.user, req.params.id, input.role);
  res.status(200).json({ success: true, data: result });
});

export const activate = asyncHandler(async (req, res) => {
  const result = await service.activateUser(req.user, req.params.id);
  res.status(200).json({ success: true, data: result });
});

export const changeDetails = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await service.changeUserDetails(req.user, req.params.id, parseBody(accountDetailsSchema, req.body)) });
});
export const assignmentOptions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await service.assignmentOptions(req.user) });
});

export const changeEmail = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await service.changeUserEmail(req.user, req.params.id, parseBody(changeEmailSchema, req.body)) });
});
export const requirePasswordChange = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await service.requirePasswordChange(req.user, req.params.id, parseBody(accountActionReasonSchema, req.body)) });
});
export const resetPassword = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ success: true, data: await service.resetUserPassword(req.user, req.params.id, parseBody(accountActionReasonSchema, req.body)) });
});

export const revokeSessions = asyncHandler(async (req, res) => {
  const { reason } = parseBody(revokeSessionsSchema, req.body);
  const result = await service.revokeUserSessions(req.user, req.params.id, reason);
  res.status(200).json({ success: true, data: result });
});

export const bulkDeactivate = asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
  if (!ids.length || ids.length > 200 || !ids.every((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))) throw new ValidationError("Choose between 1 and 200 accounts.");
  res.status(200).json({ success: true, data: await service.bulkDeactivate(req.user, ids) });
});

export const deactivate = asyncHandler(async (req, res) => {
  const result = await service.deactivateUser(req.user, req.params.id);
  res.status(200).json({ success: true, data: result });
});

export const getPermissions = asyncHandler(async (req, res) => {
  const overview = await service.getPermissionOverview(req.user, req.params.id);
  res.status(200).json({ success: true, data: overview });
});

export const setPermission = asyncHandler(async (req, res) => {
  const input = parseBody(permissionOverrideSchema, req.body);
  const result = await service.setPermissionOverride(
    req.user,
    req.params.id,
    req.params.code,
    input.effect,
    input.reason,
    { startsAt: input.startsAt, expiresAt: input.expiresAt },
  );
  res.status(200).json({ success: true, data: result });
});

export const removePermission = asyncHandler(async (req, res) => {
  const result = await service.removePermissionOverride(req.user, req.params.id, req.params.code);
  res.status(200).json({ success: true, data: result });
});

export const assignBundle = asyncHandler(async (req, res) => {
  const bundleCode = parseBody(capabilityBundleCodeSchema, req.params.code);
  const window = parseBody(bundleAssignmentSchema, req.body ?? {});
  const result = await service.assignCapabilityBundle(req.user, req.params.id, bundleCode, window);
  res.status(200).json({ success: true, data: result });
});

export const removeBundle = asyncHandler(async (req, res) => {
  const bundleCode = parseBody(capabilityBundleCodeSchema, req.params.code);
  const result = await service.removeCapabilityBundle(req.user, req.params.id, bundleCode);
  res.status(200).json({ success: true, data: result });
});

export const regenerateTempPassword = asyncHandler(async (req, res) => {
  const result = await service.regenerateTemporaryPassword(req.user, req.params.id);

  // temporaryPassword is shown exactly once, in this response only — never
  // logged, never retrievable again (same posture as create's ESDMS-001).
  res.status(200).json({
    success: true,
    data: { id: result.id, temporaryPassword: result.temporaryPassword },
  });
});
