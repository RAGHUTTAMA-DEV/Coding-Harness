import { darkTheme, noColorTheme } from "./dark";
import { lightTheme } from "./light";
import { ThemeTokens } from "./tokens";

export function isNoColorEnabled(): boolean {
  const value = process.env.NO_COLOR;
  return value !== undefined && value !== "";
}

export function resolveTheme(themeName: string = "dark"): ThemeTokens {
  if (isNoColorEnabled()) {
    return noColorTheme;
  }
  if (themeName === "light") {
    return lightTheme;
  }
  return darkTheme;
}

export function listAvailableThemes(): Array<{ id: "dark" | "light"; label: string }> {
  return [
    { id: "dark", label: "Dark (Default)" },
    { id: "light", label: "Light" }
  ];
}

export type { ThemeTokens };
