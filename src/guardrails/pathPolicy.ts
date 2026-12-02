import * as path from "path";
import * as fs from "fs";
import { GuardrailContext, GuardrailEvaluationResult, GuardrailPolicy } from "./types";

function isUncOrDevicePath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  return (
    trimmed.startsWith("\\\\") ||
    trimmed.startsWith("//") ||
    /^\\\\[?.]\\/i.test(trimmed)
  );
}

function normalizeForPlatformCompare(p: string): string {
  const normalized = path.resolve(p);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = normalizeForPlatformCompare(targetPath);
  const normRoot = normalizeForPlatformCompare(rootPath);
  if (normTarget === normRoot) return true;
  const rel = path.relative(normRoot, normTarget);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves symlinks on targetPath or its deepest existing ancestor so new files
 * inside a symlinked directory still resolve to the real destination.
 */
export function realpathWithAncestor(targetPath: string): string {
  const absTarget = path.resolve(targetPath);
  if (fs.existsSync(absTarget)) {
    try {
      return fs.realpathSync(absTarget);
    } catch {
      return absTarget;
    }
  }

  const missingSegments: string[] = [];
  let current = absTarget;
  while (true) {
    const parent = path.dirname(current);
    if (parent === current) break;
    missingSegments.unshift(path.basename(current));
    current = parent;
    if (fs.existsSync(current)) {
      try {
        const realBase = fs.realpathSync(current);
        return path.join(realBase, ...missingSegments);
      } catch {
        return absTarget;
      }
    }
  }

  return absTarget;
}

export function resolveSafeWorkspacePath(
  rawPath: string,
  workspaceDir: string,
  allowedPaths: string[] = []
): { safe: true; resolvedPath: string; realPath: string } | { safe: false; reason: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { safe: false, reason: "File path parameter cannot be empty." };
  }
  if (isUncOrDevicePath(trimmed)) {
    return { safe: false, reason: `UNC or device paths are blocked: "${trimmed}"` };
  }

  const workspaceRoot = path.resolve(workspaceDir);
  const realWorkspaceRoot = realpathWithAncestor(workspaceRoot);
  const resolvedPath = path.resolve(workspaceRoot, trimmed);
  const realTargetPath = realpathWithAncestor(resolvedPath);

  const inLogical = isWithinRoot(resolvedPath, workspaceRoot);
  const inReal = isWithinRoot(realTargetPath, realWorkspaceRoot);

  if (!inLogical || !inReal) {
    const isExplicitlyAllowed = allowedPaths.some((allowed) => {
      const resAllowed = realpathWithAncestor(path.resolve(workspaceRoot, allowed));
      return isWithinRoot(realTargetPath, resAllowed);
    });

    if (!isExplicitlyAllowed) {
      const kind = inLogical && !inReal ? "Symlink target escapes" : "Path escapes";
      return {
        safe: false,
        reason: `${kind} the workspace root boundary: "${realTargetPath}" (Workspace: "${realWorkspaceRoot}")`
      };
    }
  }

  return { safe: true, resolvedPath, realPath: realTargetPath };
}

export class PathPolicy implements GuardrailPolicy {
  name = "pathPolicy";
  description = "Guards against directory traversal, out-of-workspace file modification, and access to sensitive files.";

  private sensitivePatterns: RegExp[] = [
    /^\.env($|\..+)/i,
    /(^|[/\\])\.env($|\..+)/i,
    /(^|[/\\])\.git([/\\]config|head|index)/i,
    /(^|[/\\])(id_rsa|id_ecdsa|id_ed25519)($|\.)/i,
    /\.(pem|key|pfx|p12|pkcs12)$/i,
    /(^|[/\\])credentials\.json$/i,
    /(^|[/\\])\.ssh([/\\]|$)/i,
    /(^|[/\\])\.aws([/\\]|$)/i
  ];

  private systemPrefixes: string[] = [
    "/etc",
    "/bin",
    "/sbin",
    "/usr/bin",
    "/usr/sbin",
    "/var/run",
    "C:\\Windows",
    "C:\\Program Files",
    "C:\\Program Files (x86)"
  ];

  async evaluate(
    toolName: string,
    args: any,
    context: GuardrailContext
  ): Promise<GuardrailEvaluationResult> {
    const workspaceRoot = path.resolve(context.workspaceDir || process.cwd());

    // Check glob/grep patterns for traversal or UNC/absolute escapes
    if (toolName === "glob" || toolName === "grep") {
      const patternCandidate = args?.glob ?? args?.pattern;
      if (toolName === "glob" && typeof patternCandidate === "string") {
        if (
          isUncOrDevicePath(patternCandidate) ||
          path.isAbsolute(patternCandidate) ||
          patternCandidate.split(/[/\\]/).includes("..")
        ) {
          return {
            decision: "DENY",
            risk: "CRITICAL",
            reason: `Glob pattern escapes workspace boundary: "${patternCandidate}"`,
            violatingPolicy: this.name
          };
        }
      }
      if (toolName === "grep" && typeof args?.glob === "string") {
        if (
          isUncOrDevicePath(args.glob) ||
          path.isAbsolute(args.glob) ||
          args.glob.split(/[/\\]/).includes("..")
        ) {
          return {
            decision: "DENY",
            risk: "CRITICAL",
            reason: `Grep glob pattern escapes workspace boundary: "${args.glob}"`,
            violatingPolicy: this.name
          };
        }
      }
    }

    const rawPathCandidate = args?.path ?? args?.filePath ?? args?.targetPath;
    if (typeof rawPathCandidate !== "string") {
      return { decision: "ALLOW", risk: "LOW" };
    }

    const rawPath = rawPathCandidate.trim();
    if (!rawPath) {
      return {
        decision: "DENY",
        risk: "CRITICAL",
        reason: "File path parameter cannot be empty.",
        violatingPolicy: this.name
      };
    }

    if (isUncOrDevicePath(rawPath)) {
      return {
        decision: "DENY",
        risk: "CRITICAL",
        reason: `UNC or device paths are strictly blocked: "${rawPath}"`,
        violatingPolicy: this.name
      };
    }

    const resolvedPath = path.resolve(workspaceRoot, rawPath);
    const realTargetPath = realpathWithAncestor(resolvedPath);

    // 1. Check for system directories (against both logical and symlink-resolved paths)
    for (const sysPrefix of this.systemPrefixes) {
      const lowerPrefix = sysPrefix.toLowerCase();
      if (
        resolvedPath.toLowerCase().startsWith(lowerPrefix) ||
        realTargetPath.toLowerCase().startsWith(lowerPrefix)
      ) {
        return {
          decision: "DENY",
          risk: "CRITICAL",
          reason: `Access to system directory is strictly blocked: "${resolvedPath}"`,
          violatingPolicy: this.name
        };
      }
    }

    // 2. Check for workspace containment (logical + symlink realpath)
    const safetyCheck = resolveSafeWorkspacePath(rawPath, workspaceRoot, context.allowedPaths);
    if (!safetyCheck.safe) {
      return {
        decision: "DENY",
        risk: "CRITICAL",
        reason: safetyCheck.reason,
        violatingPolicy: this.name
      };
    }

    const rel = path.relative(workspaceRoot, safetyCheck.resolvedPath);

    // Determine if tool action is mutating
    const isMutatingAction =
      toolName === "write_file" ||
      toolName === "edit_file" ||
      toolName.includes("write") ||
      toolName.includes("edit") ||
      toolName.includes("delete") ||
      toolName.includes("remove") ||
      toolName.includes("modify");

    // 3. Check for sensitive files
    const normalizedRel = rel.replace(/\\/g, "/");
    for (const pattern of this.sensitivePatterns) {
      if (pattern.test(normalizedRel) || pattern.test(path.basename(resolvedPath))) {
        // Read tools might require ASK, mutating tools strictly DENY or ASK
        if (isMutatingAction) {
          return {
            decision: "DENY",
            risk: "CRITICAL",
            reason: `Direct modification of sensitive file is blocked: "${normalizedRel}"`,
            violatingPolicy: this.name
          };
        } else {
          return {
            decision: "ASK",
            risk: "HIGH",
            reason: `Reading sensitive credentials or configuration requires confirmation: "${normalizedRel}"`,
            violatingPolicy: this.name
          };
        }
      }
    }

    // Mutating actions require confirmation in interactive mode, otherwise LOW risk
    if (isMutatingAction) {
      return {
        decision: context.autoConfirm ? "ALLOW" : "ASK",
        risk: "MEDIUM",
        reason: `File modification on "${normalizedRel}"`
      };
    }

    return { decision: "ALLOW", risk: "LOW" };
  }
}
