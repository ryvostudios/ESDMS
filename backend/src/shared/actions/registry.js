import { providers as attendance } from "../../modules/attendance/attendance.actions.js";
import { providers as gatePass } from "../../modules/gate-pass/gate-pass.actions.js";
import { providers as leave } from "../../modules/leave/leave.actions.js";
import { providers as procurement } from "../../modules/material-demand/material-demand.actions.js";
import { providers as receiving } from "../../modules/receiving/receiving.actions.js";
import { providers as rotation } from "../../modules/rotation/rotation.actions.js";
import { providers as governance } from "../../modules/users/users.actions.js";
import { providers as insights } from "../../modules/workforce-insights/insights.actions.js";
import { providers as platform } from "../notifications/notifications.actions.js";
import { providers as backup } from "../../modules/backup/backup.actions.js";

// Action providers (docs/v2/NOTIFICATIONS.md §4). Each module lists its
// current actionable items from its own authorized services; a new module
// adds one import line here. Providers never complete or change anything.
export const PROVIDERS = [...leave, ...attendance, ...rotation, ...insights, ...gatePass, ...procurement, ...receiving, ...governance, ...platform, ...backup];
