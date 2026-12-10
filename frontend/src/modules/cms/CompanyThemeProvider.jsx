import { useEffect, useRef, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { CompanyThemeContext, paletteProperties } from "./company-theme.js";

export function CompanyThemeProvider({ children }) {
  const [palette, setPalette] = useState(null);
  const hasSaved = useRef(false);

  useEffect(() => {
    let active = true;
    apiClient.get("/cms/branding/palette", { suppressUnauthorizedHandling: true }).then(({ data }) => {
      if (active && !hasSaved.current) setPalette(data);
    }).catch(() => {}); // Compiled defaults cover startup and offline use.
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const properties = Object.entries(paletteProperties(palette));
    for (const [key, color] of properties) root.style.setProperty(key, color);
    return () => { for (const [key] of properties) root.style.removeProperty(key); };
  }, [palette]);

  function applyPalette(value) {
    hasSaved.current = true;
    setPalette(value);
  }

  return <CompanyThemeContext.Provider value={applyPalette}>{children}</CompanyThemeContext.Provider>;
}
