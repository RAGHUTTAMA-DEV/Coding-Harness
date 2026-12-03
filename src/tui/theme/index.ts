import { darkTheme, noColorTheme } from "./dark";
import { ThemeTokens } from "./tokens";

export function isNoColorEnabled(): boolean {
  const value = process.env.NO_COLOR;
  return value !== undefined && value !== "";
}

export function resolveTheme(themeName: string = "dark"): ThemeTokens {
  if (isNoColorEnabled()) {
    return noColorTheme;
  }
  return darkTheme;
}

export type { ThemeTokens };
