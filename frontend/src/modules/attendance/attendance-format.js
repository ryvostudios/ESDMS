import { APP_TIMEZONE } from "../../core/config/env.js";

// Display helpers shared by attendance screens. Categories are the stable
// semantic buckets from the server; labels come from the status catalogue.
export const CATEGORY_LABEL = {
  PRESENT: "Present", ABSENT: "Absent", LEAVE: "Leave", ROTATION: "Rotation", OFF_DUTY: "Off duty",
  PUBLIC_HOLIDAY: "Public holiday", HALF_DAY: "Half day", OTHER: "Other", UNMARKED: "Unmarked",
};
export const CATEGORY_ORDER = ["PRESENT", "ABSENT", "LEAVE", "ROTATION", "HALF_DAY", "OFF_DUTY", "PUBLIC_HOLIDAY", "OTHER", "UNMARKED"];
export const FLAG_LABEL = {
  SCHEDULED_LEAVE_MARKED_PRESENT: "On approved leave but marked present",
  RECORDED_AT_ANOTHER_SITE: "Already recorded at another site",
  ABSENT_ON_PUBLIC_HOLIDAY: "Marked absent on a public holiday",
  NOT_EXPECTED_ON_THIS_SHEET: "No longer expected on this sheet",
};

// Attendance dates are company-calendar dates (APP_TIMEZONE), not the
// device's local date.
export function localToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIMEZONE }).format(new Date());
}

export function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join("");
}
