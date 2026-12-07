import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export type ThemePreference = "dark" | "light";

export interface UserTuiSettings {
  theme: ThemePreference;
  showToolDetails: boolean;
  sessionScope: "current" | "all";
}

export const DEFAULT_TUI_SETTINGS: UserTuiSettings = {
  theme: "dark",
  showToolDetails: false,
  sessionScope: "current"
};

export function getUserSettingsPath(): string {
  return path.join(os.homedir(), ".harness", "tui-settings.json");
}

export function validateUserSettings(raw: unknown): UserTuiSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_TUI_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    theme: obj.theme === "light" ? "light" : "dark",
    showToolDetails: typeof obj.showToolDetails === "boolean" ? obj.showToolDetails : false,
    sessionScope: obj.sessionScope === "all" ? "all" : "current"
  };
}

export function loadUserSettings(filePath: string = getUserSettingsPath()): UserTuiSettings {
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_TUI_SETTINGS };
    }
    const content = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(content);
    return validateUserSettings(parsed);
  } catch {
    return { ...DEFAULT_TUI_SETTINGS };
  }
}

export function saveUserSettings(
  settings: UserTuiSettings,
  filePath: string = getUserSettingsPath()
): void {
  const validated = validateUserSettings(settings);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(validated, null, 2), "utf-8");
}
