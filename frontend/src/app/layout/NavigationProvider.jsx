import { useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { NavigationContext } from "./NavigationContext.js";

export function NavigationProvider({ children }) {
  const [entries, setEntries] = useState([]);
  useEffect(() => {
    let current = true;
    apiClient.get("/cms/navigation").then(({ data }) => {
      if (current && Array.isArray(data?.entries)) setEntries(data.entries);
    }).catch(() => {}); // Use code-defined navigation if settings are unavailable.
    return () => { current = false; };
  }, []);

  return <NavigationContext.Provider value={{ entries, setEntries }}>{children}</NavigationContext.Provider>;
}
