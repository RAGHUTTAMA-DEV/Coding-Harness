# Security Model, Permission Profiles & Sandbox Guarantees

This document describes the threat model, guardrail policies, permission profiles, and execution sandbox boundaries in **Coding-Harness**.

---

## 1. Threat Model

Coding-Harness executes LLM-generated tool calls (file reads/writes, shell commands, MCP tools) inside a local workspace. Primary risks addressed:

1. **Workspace Escape**: Traversal (`..`), UNC/device paths (`\\\\server\\share`, `\\\\?\\`), or symlinks/junctions pointing outside the authorized workspace.
2. **Credential & Secret Exposure**: Accidental reads/writes of `.env`, SSH keys, private keys, or leaking environment secrets (`GEMINI_API_KEY`, `AWS_SECRET_ACCESS_KEY`) into child shell processes, stdout/stderr, or event logs.
3. **Destructive or Unbounded Execution**: `rm -rf`, force pushes, reverse shells, infinite agent loops, or hanging child process trees.
4. **Concurrent Run Cross-Talk**: Multiple agents running concurrently mutating `process.cwd()` or overwriting shared global state.

---

## 2. Permission Profiles

Configured via `PermissionProfile` (`src/guardrails/types.ts`) and enforced by `PolicyEngine` (`src/guardrails/policyEngine.ts`):

| Profile | Mutating Tools | `LOW` / `MEDIUM` `ASK` | `HIGH` / `CRITICAL` `ASK` | `DENY` |
| :--- | :--- | :--- | :--- | :--- |
| `read-only` | **Denied** | Interactive prompt (never auto-confirmed) | **Denied** in headless; prompt in REPL | **Terminal DENY** |
| `workspace-write` | Allowed inside workspace | Auto-confirmed if `autoConfirm: true` | **Denied** in headless; prompt in REPL | **Terminal DENY** |
| `trusted` | Allowed inside workspace | Auto-confirmed if `autoConfirm: true` | Auto-confirmed if `autoConfirm: true` | **Terminal DENY** |
| `untrusted` | Subject to `ASK` / `DENY` | **Denied** in headless; prompt in REPL | **Denied** | **Terminal DENY** |

**Invariant:** `DENY` is terminal across all profiles and cannot be overridden by `autoConfirm` or `headless` flags. All decisions are recorded in `PolicyEngine.getApprovalHistory()`.

---

## 3. Filesystem & Path Policy (`PathPolicy`)

* All file tools (`read_file`, `write_file`, `edit_file`, `check_syntax`, `glob`, `grep`) resolve paths against `ToolExecutionContext.cwd` — never `process.chdir()`.
* `resolveSafeWorkspacePath()` + `realpathWithAncestor()` resolve symlinks and directory junctions (including non-existent nested paths under a symlinked parent) before allowing access.
* UNC paths (`\\\\`, `//`), device paths (`\\\\?\\`, `\\\\.\\`), system directories, and `glob`/`grep` `..` traversals are blocked.
* Sensitive files (`.env*`, `.ssh`, `.aws`, `*.pem`, `*.key`, `credentials.json`) are denied for mutation and require `HIGH`-risk confirmation for reads.

---

## 4. Command Sandbox (`ExecutionBackend`)

Implemented in `src/sandbox/executionBackend.ts`:

* **`LocalExecutionBackend` (Default)**:
  * **Allowlisted Environment**: Child processes only receive `DEFAULT_ENV_ALLOWLIST` (`PATH`, `HOME`, `USERPROFILE`, `TEMP`, `TMP`, `SystemRoot`, `ComSpec`, etc.), stripping API keys and host secrets.
  * **Secret Redaction**: `SecretScanner.redact()` scrubs API keys, bearer tokens, private keys, and password assignments from stdout/stderr and JSONL event logs.
  * **Process-Tree Termination**: On timeout or `AbortSignal`, terminates the full process tree (`taskkill /T /F` + `SIGKILL` fallback on Windows; `-pid` process group kill on POSIX).
  * **Limitation**: Relies on `PathPolicy` and `CommandPolicy` rather than OS kernel filesystem/network namespaces.
* **`DockerExecutionBackend` (Stronger Isolation)**:
  * Runs commands inside an ephemeral container (`docker run --rm --network=none --memory=512m --cpus=1 --pids-limit=64`) mounting only the target workspace at `/workspace`.
  * **Limitation**: Requires a running Docker daemon and configured container image.
