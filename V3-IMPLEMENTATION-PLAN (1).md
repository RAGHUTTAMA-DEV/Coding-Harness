# Coding-Harness V3 — Repository-Specific Implementation Plan

> **Goal:** Implement the V3 full-screen terminal experience described in `V3-FEATURE-SPEC.md`.  
> **Repository:** `RAGHUTTAMA-DEV/Coding-Harness`  
> **Runtime:** TypeScript + Bun  
> **Implementation style:** Incremental migration, preserving the existing agent runtime and headless CLI.

---

## 1. Instructions to the coding agent

You are modifying an existing, functioning AI coding-agent runtime. This is not a greenfield rewrite.

### Non-negotiable rules

1. Read the current repository before editing. The remote `main` branch may have changed since this plan was written.
2. Treat `V3-FEATURE-SPEC.md` as the product contract.
3. Preserve the current agent loop and its safety mechanisms.
4. Do not replace the provider registry, session store, MCP manager, permission gate, guardrails, budget manager, snapshots, orchestration, or tools with mock implementations.
5. Do not implement a command that only prints “success” without completing its real operation.
6. Do not put the entire TUI in `src/cli/repl.ts`.
7. Do not introduce direct, unguarded shell execution from UI components.
8. Do not expose API keys, OAuth tokens, hidden reasoning, or raw secrets in logs/UI.
9. Keep `src/cli/headless.ts` independent from the TUI framework.
10. Implement in small phases. Run tests after each phase and keep the application runnable.
11. Do not delete old REPL behavior until the replacement has parity for the supported flows.
12. If a proposed feature requires a missing runtime API, first add a narrow tested runtime API or explicitly defer the feature. Never fake it.

### First action

Before changing files, inspect:
- `package.json`, `bun.lock`, `tsconfig.json`
- `src/cli/repl.ts`, `src/cli/headless.ts`
- `src/agent.ts`
- `src/providers/registry.ts`, `src/providers/types.ts`
- `src/session/sessionStore.ts`
- `src/permissions/permissionGate.ts`
- `src/guardrails/`
- `src/mcp/`
- `src/orchestration/`
- `src/runtime/`
- `src/observability/`
- `src/snapshots/`
- `src/context/`
- current tests and CI workflow

Write a short baseline note in the PR/implementation log: existing scripts, current test status, actual exported APIs, and any mismatch between this plan and the checked-out branch.

---

## 2. Technical direction and dependency decision

### Recommended renderer: OpenTUI

Evaluate OpenTUI as the preferred TUI foundation:
- `@opentui/core` provides the native terminal renderer and event loop.
- `@opentui/solid` provides Solid components and reactive state.
- OpenTUI is used by OpenCode and supports a component tree, layout, terminal input, and incremental cell updates.

**Do not install blindly.** The current OpenTUI documentation lists Bun 1.3.14+ as a project requirement. The repository's `bun.lock`/historical test output indicates Bun 1.3.5 was used at an earlier point, so first check the developer's actual Bun version and update policy. Validate native package support on Windows x64, which is an important target for this project.

Official references:
- OpenTUI docs: https://opentui.com/docs/
- Runtime/platform support: https://opentui.com/docs/getting-started/runtime-support/
- Solid binding setup: https://opentui.com/docs/bindings/solid/
- OpenCode TUI interaction reference: https://opencode.ai/docs/cli/tui/

### Dependency spike before committing

Create a small isolated spike/branch:
1. Install a compatible OpenTUI release and Solid binding only after confirming Bun support.
2. Render a full-screen view with header, scrollable body, multiline composer, overlay, keyboard events, and resize handling.
3. Verify alternate-screen cleanup after normal exit, thrown exception, and Ctrl+C.
4. Verify Windows Terminal + PowerShell.
5. Verify streaming updates do not flicker or lose input focus.
6. Verify the renderer can coexist with current Node/Bun APIs used by the runtime.
7. Record exact versions in `package.json` and lockfile.

If OpenTUI does not pass the compatibility spike, evaluate another actively maintained terminal UI framework. Do not fall back to hand-writing a complete ANSI renderer as the first choice.

### Framework isolation

Only `src/tui/**` should import OpenTUI packages. The agent runtime, providers, session store, and headless CLI must not import OpenTUI.

---

## 3. Target architecture

```text
src/
├── cli/
│   ├── repl.ts                 # compatibility entry / delegates to TUI app
│   ├── tui.ts                  # full-screen TUI bootstrap
│   ├── headless.ts             # unchanged, no TUI dependency
│   ├── eval.ts
│   ├── mcp.ts
│   └── snapshot.ts
│
├── tui/
│   ├── app/
│   │   ├── App.tsx             # root component
│   │   ├── bootstrap.ts        # dependency composition
│   │   └── lifecycle.ts        # terminal setup/cleanup
│   ├── state/
│   │   ├── appStore.ts         # active view, overlay, runtime status
│   │   ├── conversationStore.ts
│   │   ├── composerStore.ts
│   │   └── sessionStore.ts     # UI state only; not persistence
│   ├── components/
│   │   ├── Header.tsx
│   │   ├── ConversationView.tsx
│   │   ├── Message.tsx
│   │   ├── Composer.tsx
│   │   ├── StatusBar.tsx
│   │   ├── ToolActivity.tsx
│   │   ├── DiffPreview.tsx
│   │   ├── ApprovalCard.tsx
│   │   └── EmptyState.tsx
│   ├── overlays/
│   │   ├── CommandPalette.tsx
│   │   ├── SessionPicker.tsx
│   │   ├── ModelPicker.tsx
│   │   ├── AgentPicker.tsx
│   │   ├── McpManager.tsx
│   │   ├── HelpDialog.tsx
│   │   ├── ThemePicker.tsx
│   │   └── ConfirmDialog.tsx
│   ├── commands/
│   │   ├── types.ts
│   │   ├── registry.ts
│   │   ├── parser.ts
│   │   ├── executor.ts
│   │   └── definitions/
│   ├── keybindings/
│   │   ├── types.ts
│   │   ├── defaults.ts
│   │   └── manager.ts
│   ├── services/
│   │   ├── applicationController.ts
│   │   ├── agentAdapter.ts
│   │   ├── sessionService.ts
│   │   ├── modelService.ts
│   │   └── workspaceService.ts
│   ├── events/
│   │   ├── runtimeEventAdapter.ts
│   │   └── uiEvents.ts
│   ├── theme/
│   │   ├── tokens.ts
│   │   ├── dark.ts
│   │   ├── light.ts
│   │   └── index.ts
│   ├── renderers/
│   │   ├── markdown.ts
│   │   ├── code.ts
│   │   └── terminalOutput.ts
│   └── tests/
│       ├── commands.test.ts
│       ├── keybindings.test.ts
│       ├── state.test.ts
│       └── sessionFlow.test.ts
│
├── agent.ts
├── providers/
├── session/
├── permissions/
├── guardrails/
├── mcp/
├── orchestration/
├── runtime/
├── observability/
├── snapshots/
├── context/
├── repo/
└── tools/
```

This is a target shape, not a requirement to create empty files. Add modules when they have real responsibilities.

### Layer boundaries

**TUI components**
- Render props/state.
- Emit user intents.
- Do not instantiate Agent, ProviderRegistry, SessionStore, MCP clients, or PolicyEngine directly.
- Do not execute shell commands or mutate session files directly.

**Application controller/services**
- Coordinate commands and UI actions.
- Call existing runtime APIs.
- Translate runtime results/events into UI state.
- Own application-level transitions such as session switch and model change.

**Existing runtime**
- Remains the source of truth for agent execution, tools, policies, providers, sessions, MCP, orchestration, and budgets.

---

## 4. Phase 0 — Baseline and compatibility spike

### Tasks

1. Create a clean working branch, e.g. `feat/v3-terminal-ui`.
2. Run the existing test suite and record the exact result.
3. Run current start command and headless command.
4. Inspect current exports and signatures in the runtime modules.
5. Check Bun version and Windows environment.
6. Spike OpenTUI + Solid.
7. Verify native install/build/run on Windows x64.
8. Decide and pin exact dependency versions.

### Deliverables

- Baseline test report.
- Dependency compatibility note.
- Minimal TUI spike removed or retained as a tested prototype.
- Decision record for renderer.

### Gate

Do not proceed if:
- The selected framework cannot run on the target Bun/Windows environment.
- It cannot restore terminal state reliably.
- It breaks the headless bundle.
- It cannot handle multiline input and overlays.

---

## 5. Phase 1 — Runtime adapter and application shell

### 5.1 Extract composition from `src/cli/repl.ts`

The current REPL performs many responsibilities in one file: environment loading, model construction, MCP setup, agent construction, session resume, command handling, prompt input, event rendering, and status printing.

Refactor without changing behavior:
1. Extract bootstrap/config loading into a small CLI composition module.
2. Reuse `ProviderRegistry` rather than duplicating provider construction if current APIs support it.
3. Create an `ApplicationController` that receives dependencies.
4. Create an `AgentAdapter` around the existing `Agent` instance.
5. Keep the current readline REPL runnable temporarily as a legacy fallback.
6. Do not alter agent semantics while extracting.

### 5.2 Define typed UI events

Create a normalized event model. Example shape:

```ts
export type RuntimeUiEvent =
  | { type: "run.started"; runId: string; sessionId: string }
  | { type: "assistant.delta"; runId: string; text: string }
  | { type: "tool.started"; runId: string; callId: string; name: string; summary?: string }
  | { type: "tool.completed"; runId: string; callId: string; durationMs?: number; preview?: string }
  | { type: "tool.failed"; runId: string; callId: string; message: string }
  | { type: "approval.requested"; requestId: string; summary: string }
  | { type: "context.compacted"; summary?: string }
  | { type: "run.interrupted"; runId: string }
  | { type: "run.completed"; runId: string };
```

This is an adapter contract, not a claim that all these events already exist. Map only what the runtime exposes. Add missing hooks narrowly and test them. Never emit private chain-of-thought as `assistant.delta`; only user-visible assistant text should reach the conversation renderer.

### 5.3 Application state

Keep UI state separate from persistent domain state.

Suggested state:
- `activeOverlay`
- `activeSessionId`
- `activeWorkspace`
- `activeModel`
- `activeAgentRole`
- `runtimeStatus`
- `messages`
- `toolActivities`
- `composerDraft`
- `composerMode`
- `scrollPosition`
- `theme`
- `showToolDetails`
- `pendingApproval`

Do not duplicate full session persistence data in a second UI database.

### 5.4 Build the first screen

Implement:
- Header.
- Empty state.
- Conversation viewport.
- Multiline composer.
- Composer footer.
- Status bar.
- Global overlay host.

Use static mock data only for component development tests. The running app must use real runtime state.

### Tests

- Application state transitions.
- Terminal lifecycle cleanup.
- Resize handling.
- Composer draft persistence across overlay open/close.
- Headless entry import/build test to prove no TUI dependency.

### Gate

A user can launch the TUI, type a prompt, receive streamed assistant output, see tool activity, and exit cleanly.

---

## 6. Phase 2 — Command registry and palette

### 6.1 Registry types

Create a typed command contract:

```ts
export interface CommandContext {
  app: ApplicationController;
  args: string[];
}

export interface CommandDefinition {
  id: string;
  name: string;
  aliases?: string[];
  description: string;
  category: string;
  usage?: string;
  isAvailable?: (app: ApplicationController) => boolean;
  unavailableReason?: (app: ApplicationController) => string | undefined;
  canRunWhileBusy?: boolean;
  requiresConfirmation?: boolean;
  execute: (context: CommandContext) => Promise<void>;
}
```

Adapt the contract to the actual app types. Avoid passing the entire mutable renderer instance to command handlers.

### 6.2 Parser and completion

- Parse `/command args` without treating normal prompts as commands.
- Support quoted arguments where needed.
- Preserve the raw draft on parse errors.
- Resolve aliases to canonical command IDs.
- Build suggestions from registry metadata.
- Filter by name, alias, and description.
- Keep keyboard selection stable as results change.
- Add unit tests for empty input, partial command, alias, quoted args, unknown command, and command arguments.

### 6.3 Implement first commands

Implement real handlers for:
- `/help`
- `/new`
- `/sessions`
- `/models`
- `/agents` only if active role switching is supported
- `/mode`
- `/snapshot`
- `/checkpoint`
- `/status`
- `/exit`

For commands not yet implemented, do not register a fake command. Add them in later phases when their backing service is ready.

### 6.4 Global palette

- `Ctrl+P` opens palette.
- Search all registered actions.
- Show shortcut and category.
- Support disabled actions with an explanation only if useful.
- Palette and slash suggestions use the same registry metadata.

### Tests

- Registry duplicate detection.
- Alias resolution.
- Parser behavior.
- Palette filtering.
- Busy-state command availability.
- Confirmation requirement enforcement.

---

## 7. Phase 3 — Session browser and session correctness

### 7.1 Inspect SessionStore APIs first

Read `src/session/sessionStore.ts` and its tests before implementation. The README describes append-only JSONL tree persistence, branching, migrations, and session discovery. Use the actual API signatures rather than assuming method names or metadata fields.

Create `SessionService` as a thin adapter:
- list sessions
- load/resume session
- create new session
- persist/flush current session
- delete session only after explicit confirmation
- rename only if supported or after adding metadata safely
- branch only if supported

### 7.2 Session picker UI

- Searchable list.
- Recent-first order.
- Current session marker.
- Session ID and project path.
- Last activity if metadata exists.
- Empty/error/loading states.
- Keyboard navigation.
- Enter resumes selected session.
- `N` or action button creates a new session.
- Delete is behind a confirmation dialog.

### 7.3 Atomic switch behavior

Implement a single controller method such as `switchSession(sessionId)`:
1. Prevent conflicting session transition while an unsafe operation is active.
2. Flush/persist current session as required.
3. Load target session.
4. Validate the loaded history.
5. Update Agent history and active session ID.
6. Update UI state and reset only session-specific transient state.
7. Restore scroll position/draft if session tabs are later added.
8. On failure, retain the prior active session and show an error.

Do not update `currentSessionId` before the load succeeds.

### Tests

- Create and resume.
- Switch with existing history.
- Failed load retains old active session.
- Empty session handling.
- Branch preservation.
- Delete confirmation.
- Session migration compatibility.

---

## 8. Phase 4 — Model and agent pickers

### 8.1 Model service

Inspect `src/providers/registry.ts`, provider config, and provider capability types. Use the existing registry as the source of truth.

Model picker:
- Group models by provider.
- Display configured state and capabilities.
- Search.
- Current model marker.
- Missing credential explanation.
- Async health status.
- Switch and persist using existing supported APIs.

Do not hardcode only Ollama/Gemini models in the TUI. Do not expose secrets.

### 8.2 Agent service

Inspect current role configuration and active agent support. Determine whether the primary interactive `Agent` can change role/system prompt safely without reconstructing or losing state.

- Only list roles that are actually wired.
- Clearly distinguish primary roles from subagent roles.
- Preserve tool permissions and budgets.
- Show current role.
- Add tests for switching and persistence if supported.

### Tests

- Provider registry enumeration.
- Capability filtering.
- Missing credential state.
- Model switch failure preserves current model.
- Role picker does not show unavailable roles.
- Role switch preserves session history and guardrails.

---

## 9. Phase 5 — Composer intelligence

Implement in separate increments.

### 9.1 Multiline editing

- Cursor movement.
- Insert/delete.
- `Shift+Enter` and `Ctrl+J`.
- Paste handling.
- Draft preservation.
- Submission only on intended Enter behavior.
- History navigation only when cursor is at a safe boundary.

### 9.2 `@` mentions

Inspect `src/context/` mention resolver and `src/repo/` index APIs.

- Build suggestions from workspace-safe file metadata.
- Respect ignore files and path policies.
- Support multiple mentions.
- Insert structured references.
- Resolve through existing context logic.
- Add tests for path traversal, ignored paths, empty query, large directories, and line ranges if supported.

### 9.3 Shell mode

- `!` at the beginning of an empty draft enters shell mode.
- Route execution through the existing `run_command`/guarded command service.
- Reuse approval, timeout, output-size, path, and audit rules.
- Do not create a direct `Bun.spawn` shortcut inside a component.
- Render output safely and collapsibly.

### 9.4 External editor

- Prefer `$VISUAL`, then `$EDITOR`.
- On Windows, handle executable + arguments correctly.
- Use temporary draft file.
- Preserve draft if editor fails.
- Clean temporary file in `finally`.
- Test spaces in paths and missing editor.

---

## 10. Phase 6 — Tool activity, streaming, Markdown, and diffs

### 10.1 Runtime event adapter

Map actual callbacks/events from `Agent.run()` and EventBus. Avoid double-reporting the same tool event if both callbacks and EventBus emit it.

Every tool activity has a stable call ID. If the runtime does not provide one, create it at the adapter boundary and keep it stable for start/result pairing.

### 10.2 Tool activity renderer

- Compact collapsed row by default.
- Expand for sanitized arguments/output.
- Show status and duration.
- Distinguish denied, cancelled, failed, and successful.
- Truncate long output and allow expansion.
- Sanitize ANSI/control characters.
- Redact secrets.
- Do not let untrusted output render as UI markup.

### 10.3 Markdown renderer

- Headings, paragraphs, lists, blockquotes, inline/fenced code, tables.
- Width-aware wrapping.
- Narrow-terminal table fallback.
- Code language labels.
- Preserve streaming partial blocks.
- Add snapshot tests for rendering.

### 10.4 Diff and approval

Inspect existing permission and diff preview flow. The UI should display the existing approval request, not invent a parallel policy.

- Diff summary and expanded hunks.
- Approve/deny/session decision only when supported by the permission API.
- Show target, operation, reason, and scope.
- Default focus should be the safe choice.
- Destructive operations require explicit confirmation.
- Test denied/approved/expired/error paths.

---

## 11. Phase 7 — MCP manager, themes, settings, diagnostics

### MCP manager

Reuse:
- `src/mcp/serverRegistry.ts`
- `src/mcp/manager.ts`
- `src/mcp/client.ts`
- `src/mcp/auth.ts`
- `src/mcp/toolAdapter.ts`

Expose connection state, discovered tool counts, policy filters, and errors. Keep OAuth token handling inside the existing auth layer. Never print tokens.

### Themes/settings

- Semantic color tokens.
- Dark theme first.
- Light theme if renderer supports it.
- Persist user preferences outside the repository.
- Handle `NO_COLOR`.
- Add configuration schema validation and safe defaults.

### Status/debug

Use actual runtime values:
- workspace
- session
- provider/model
- agent role
- execution mode
- token usage/context window
- budget counters
- policy profile
- MCP status
- Bun/OS/terminal info

Redact secrets and sensitive environment values.

---

## 12. Phase 8 — Session tabs and advanced interactions

Only after core TUI is stable:
- Session tabs.
- Tab navigation.
- Session branch timeline.
- Side question (`/btw`) only if there is a clean non-persisting runtime call path.
- Prompt queue and steering only if the agent runtime exposes explicit APIs.
- Context sidebar.
- More advanced theme customization.

Do not add queue/steering by abusing `Agent.isInterrupted` or mutating internal arrays. Add a typed runtime API with tests first.

---

## 13. Migration strategy

### Keep a safe fallback

During development:
- Keep the old readline REPL available behind a temporary script such as `start:legacy`.
- Make the new TUI the normal interactive `start` command only after Phase 1 parity works.
- Keep the `harness` binary/headless entry separate.
- Remove legacy code only after all supported commands are migrated and tests cover them.

Suggested scripts after implementation (adjust to actual build system):

```json
{
  "scripts": {
    "start": "bun run src/cli/tui.ts",
    "start:legacy": "bun run src/cli/repl-legacy.ts",
    "headless": "bun run src/cli/headless.ts",
    "test": "bun test",
    "typecheck": "tsc --noEmit"
  }
}
```

Do not copy this JSON blindly if existing scripts or build outputs differ.

### Avoid a big-bang rewrite

Each phase should leave the app runnable. Do not merge all phases into one massive unreviewable change.

---

## 14. Testing strategy

### Unit tests

- Command registry/parser/completion.
- Keybinding manager.
- State transitions.
- Session service.
- Model service.
- Agent role service.
- Mention resolver adapter.
- Tool event mapping.
- Output sanitization.
- Theme/config validation.

### Component tests

Use the renderer's in-memory/test renderer if supported:
- Header states.
- Empty screen.
- Composer interactions.
- Slash suggestions.
- Command palette.
- Session picker.
- Model picker.
- Tool cards.
- Approval dialog.
- Resize behavior.

### Integration tests

- Launch TUI with a fake/test model provider.
- Send prompt.
- Stream response.
- Trigger a fake tool call.
- Show approval request and decision.
- Persist and resume session.
- Switch model.
- Exit and verify terminal cleanup.

### Existing regression tests

Run the entire existing test suite after every phase. Preserve tests for:
- Agent loop.
- Tool execution.
- Guardrails.
- Permissions.
- MCP and OAuth.
- Session persistence/migrations.
- Snapshots/checkpoints.
- Orchestration.
- Context/compaction.
- Eval harness.

### Platform matrix

At minimum:
- Windows 11 + Windows Terminal + PowerShell + supported Bun.
- Linux terminal + supported Bun.
- macOS terminal + supported Bun.

Test:
- Normal exit.
- Ctrl+C during idle.
- Ctrl+C during model stream.
- Ctrl+C during tool execution.
- Exception during render.
- Terminal resize.
- Narrow terminal.
- No color.
- Unicode/paste.

### Performance checks

- Large conversation history.
- Large tool output.
- Rapid streaming.
- Many session rows.
- Frequent terminal resize.
- Repeated open/close overlays.

---

## 15. Definition of done per phase

### Phase 0
- [ ] Framework spike passes on Windows.
- [ ] Exact versions pinned.
- [ ] Baseline test report captured.

### Phase 1
- [ ] Full-screen app shell works.
- [ ] Prompt reaches existing Agent.
- [ ] Streaming and tool activity appear.
- [ ] Headless CLI remains isolated.
- [ ] Terminal cleanup is reliable.

### Phase 2
- [ ] Registry drives slash suggestions, help, and palette.
- [ ] Commands are real and tested.
- [ ] No large command `if/else` chain remains.

### Phase 3
- [ ] Sessions browse/search/resume correctly.
- [ ] Switching is safe and atomic.
- [ ] Session tree/branch semantics remain intact.

### Phase 4
- [ ] Model picker uses ProviderRegistry.
- [ ] Agent picker lists only valid active roles.
- [ ] No secrets shown.

### Phase 5
- [ ] Multiline composer.
- [ ] `@` mentions respect workspace boundaries.
- [ ] `!` shell uses guarded execution.
- [ ] External editor preserves drafts.

### Phase 6
- [ ] Tool activity is clear and safe.
- [ ] Markdown/code rendering works.
- [ ] Diff/approval uses existing permission system.

### Phase 7
- [ ] MCP manager works through existing services.
- [ ] Theme/settings persist.
- [ ] Status/debug are accurate and redacted.

### Phase 8
- [ ] Tabs and advanced interactions are implemented only where runtime semantics support them.

---

## 16. Recommended delivery sequence

Deliver in reviewable PRs/commits:

1. `chore(tui): add renderer compatibility spike`
2. `refactor(cli): extract interactive app composition`
3. `feat(tui): add full-screen application shell`
4. `feat(tui): add command registry and slash palette`
5. `feat(tui): add global action palette and keybindings`
6. `feat(tui): add session browser`
7. `feat(tui): add provider and agent pickers`
8. `feat(tui): add multiline composer and mentions`
9. `feat(tui): add guarded shell mode and editor integration`
10. `feat(tui): render tool activity and markdown`
11. `feat(tui): add diff approvals and MCP manager`
12. `feat(tui): add themes, settings, and diagnostics`
13. `feat(tui): add tabs and advanced workflows`

Commit names are suggestions; adapt to the repository's conventions.

---

## 17. Final instruction to the implementation agent

Start with Phase 0 and Phase 1 only. Do not attempt the entire roadmap in one pass.

Before coding, inspect the current branch and produce:
1. A concise map of actual APIs that the TUI can call.
2. A list of any missing runtime APIs.
3. The OpenTUI/Bun/Windows compatibility result.
4. A phased file-change plan.

Then implement Phase 1, run tests, and report:
- Files changed.
- New dependencies and versions.
- Commands verified.
- Tests run and results.
- Windows terminal behavior.
- Known limitations.

Continue to the next phase only after the current phase passes its gate.

**The central architectural rule: Coding-Harness remains the agent runtime. V3 makes it a professional terminal application without compromising the runtime's safety, persistence, or headless operation.**
