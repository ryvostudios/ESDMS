import { summary } from "../actions/actions.service.js";

// "Needs attention" on the homepage: the Action Center's own provider
// summary (docs/v2/NOTIFICATIONS.md §4), so the two can never disagree.
// A failing provider shows as "couldn't check", never as zero.
export async function attentionFor(actor) {
  const { providers } = await summary(actor);
  return providers.filter((p) => p.error || p.count > 0)
    .map((p) => ({ id: p.id, module: p.module, label: p.label, count: p.count, error: p.error, to: `/actions?provider=${encodeURIComponent(p.id)}` }));
}
