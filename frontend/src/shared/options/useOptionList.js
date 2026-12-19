import { useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";

// V2.1 Phase C: configurable business option lists (Administration Center ›
// Option Lists). One request per list per page load; the built-in values are
// the fallback until it answers (or if it fails), so forms always work.
const cache = new Map();

export function loadOptionList(key) {
  if (!cache.has(key)) {
    cache.set(key, apiClient.get(`/cms/options/${key}`).then((response) => response.data).catch((error) => {
      cache.delete(key);
      throw error;
    }));
  }
  return cache.get(key);
}

export function invalidateOptionList(key) {
  cache.delete(key);
}

// fallback: [[code, label], ...] or [code, ...]. `keep`: a current value that
// stays selectable even if archived (editing a historical record).
export function useOptionList(key, fallback = [], keep = null) {
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    let active = true;
    loadOptionList(key).then((data) => active && setLoaded(data)).catch(() => {});
    return () => { active = false; };
  }, [key]);
  const all = loaded ?? fallback.map((entry) => (Array.isArray(entry)
    ? { code: entry[0], label: entry[1], isActive: true }
    : { code: entry, label: entry, isActive: true }));
  const options = all.filter((option) => option.isActive || option.code === keep);
  const labelOf = (code) => all.find((option) => option.code === code)?.label ?? code;
  return { options, labelOf };
}
