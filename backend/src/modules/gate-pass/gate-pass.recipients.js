import { resolveEligibleRecipients } from "../../shared/notifications/recipient-resolver.js";

// Who may currently open this gate pass (mirrors isWithinGatePassScope:
// same site, then view_site, or view_own in the issuing department), as
// active users with effective permissions (DENY applied). Per-user notices
// about a pass go only to people in this set, so a requester or approver
// who has since lost access isn't told about it.
export async function gatePassViewers(client, gatePass) {
  // Sequential: one transaction client runs one query at a time.
  const site = await resolveEligibleRecipients({ capabilityCode: "gate_pass.view_site", siteId: gatePass.site_id, executor: client });
  const own = await resolveEligibleRecipients({ capabilityCode: "gate_pass.view_own", siteId: gatePass.site_id, departmentId: gatePass.issuing_department_id, executor: client });
  const ids = [...new Set([...site, ...own])];
  if (!ids.length) return new Set();
  // Site is absolute for gate passes, even for broad-scope holders.
  const { rows } = await client.query("SELECT id FROM users WHERE id = ANY($1::uuid[]) AND site_id = $2", [ids, gatePass.site_id]);
  return new Set(rows.map((r) => r.id));
}

export async function onlyViewers(client, gatePass, userIds) {
  const viewers = await gatePassViewers(client, gatePass);
  return userIds.filter((id) => viewers.has(id));
}
