import { createContext } from "react";

export const CompanyThemeContext = createContext(() => {});

const PROPERTIES = {
  primary: "--company-primary",
  secondary: "--company-secondary",
  accent: "--company-accent",
  background: "--company-background",
};

export function paletteProperties(palette) {
  const properties = Object.fromEntries(
    Object.entries(PROPERTIES).flatMap(([token, property]) => {
      const value = palette?.[token];
      return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? [[property, value]] : [];
    }),
  );
  const primary = properties["--company-primary"];
  if (primary) {
    properties["--company-primary-hover"] = `color-mix(in srgb, ${primary} 85%, black)`;
    properties["--company-primary-active"] = `color-mix(in srgb, ${primary} 75%, black)`;
  }
  return properties;
}
