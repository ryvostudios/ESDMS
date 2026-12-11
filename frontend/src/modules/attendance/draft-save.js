import { attendanceApi } from "./api.js";

// Keep each transaction within the server's 1,000-entry limit. A failed batch
// stops immediately; the screen checkpoints only acknowledged changes.
export async function saveDraftEntries({ siteId, date, baseRevision, entries }, onSaved) {
  let revision = baseRevision;
  for (let offset = 0; offset < entries.length; offset += 1000) {
    const batch = entries.slice(offset, offset + 1000);
    const { data } = await attendanceApi.saveSheet({ siteId, date, baseRevision: revision, entries: batch });
    revision = data.revision;
    onSaved(batch, data);
  }
  return revision;
}
