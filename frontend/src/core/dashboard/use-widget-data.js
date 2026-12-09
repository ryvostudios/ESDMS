import { useEffect, useState } from "react";

// Loads one widget's data. Failures stay inside the widget.
export function useWidgetData(load, deps = []) {
  const [state, setState] = useState({ data: undefined, error: null });
  useEffect(() => {
    let live = true;
    load().then((data) => live && setState({ data, error: null }))
      .catch((e) => live && setState({ data: null, error: e.status === 503 ? "This module is unavailable right now." : (e.message || "Couldn't load this section.") }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
