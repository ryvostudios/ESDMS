import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiClient } from "../api/client.js";
import { moduleForPath } from "./module-paths.js";

const ModuleStatesContext = createContext({ modules: [], moduleAt: () => null, refresh: () => {} });

// Effective module states at the user's site, for navigation and page guards
// only. The backend enforces the same states on every API request, so a stale
// or failed load here can never grant access — it only affects what is shown.
export function ModuleStatesProvider({ children }) {
  const [modules, setModules] = useState([]);

  const refresh = useCallback(
    () =>
      apiClient
        .get("/modules")
        .then((response) => setModules(Array.isArray(response?.data) ? response.data : []))
        .catch(() => {
          /* keep the last known states; the server still enforces */
        }),
    [],
  );

  useEffect(() => {
    let active = true;
    apiClient
      .get("/modules")
      .then((response) => {
        if (active) setModules(Array.isArray(response?.data) ? response.data : []);
      })
      .catch(() => {});
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const value = useMemo(
    () => ({ modules, moduleAt: (pathname) => moduleForPath(modules, pathname), refresh }),
    [modules, refresh],
  );
  return <ModuleStatesContext.Provider value={value}>{children}</ModuleStatesContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useModuleStates() {
  return useContext(ModuleStatesContext);
}
