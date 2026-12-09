// Maps a client path to the module that owns it, using the navigation paths
// each module declares in its backend manifest (longest prefix wins). No
// per-route annotations: a new module's pages are covered by its manifest.
export function moduleForPath(modules, pathname) {
  let best = null;
  let bestLength = 0;
  for (const module of modules) {
    for (const { path } of module.navigation ?? []) {
      const matches = pathname === path || pathname.startsWith(`${path}/`);
      if (matches && path.length > bestLength) {
        best = module;
        bestLength = path.length;
      }
    }
  }
  return best;
}

export const UNAVAILABLE_STATES = new Set(["DISABLED", "MAINTENANCE", "NOT_IMPLEMENTED"]);
