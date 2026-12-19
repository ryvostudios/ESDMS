import { lazy } from "react";

// Widget id (declared in the backend module manifests) → component. A new
// module adds its widgets here; the homepage itself doesn't change. Each
// component loads lazily and fetches its own data from its module's API.
const named = (loader, name) => lazy(() => loader().then((m) => ({ default: m[name] })));
const platform = () => import("./PlatformWidgets.jsx");
const attendance = () => import("../../modules/attendance/widgets.jsx");
const leave = () => import("../../modules/leave/widgets.jsx");
const rotation = () => import("../../modules/rotation/widgets.jsx");
const workforce = () => import("../../modules/workforce/widgets.jsx");
const insights = () => import("../../modules/workforce-insights/widgets.jsx");
const links = () => import("./LinksWidget.jsx");

export const WIDGETS = {
  "platform.attention": named(platform, "AttentionWidget"),
  "platform.system": named(platform, "SystemWidget"),
  "notifications.recent": named(platform, "RecentNotificationsWidget"),
  "notifications.announcements": named(platform, "AnnouncementsWidget"),
  "attendance.sheet-today": named(attendance, "SheetTodayWidget"),
  "attendance.my-day": named(attendance, "MyDayWidget"),
  "leave.my-requests": named(leave, "MyLeaveWidget"),
  "leave.review": named(leave, "LeaveReviewWidget"),
  "rotation.my-rotation": named(rotation, "MyRotationWidget"),
  "workforce.my-records": named(workforce, "MyRecordsWidget"),
  "workforce_insights.summary": named(insights, "SummaryWidget"),
  "workforce_insights.setup": named(insights, "SetupWidget"),
  "workforce_insights.calendar": named(insights, "CalendarWidget"),
};
// Shortcut-only widgets render their own permitted links.
export const LinksWidgetComponent = named(links, "LinksWidget");
