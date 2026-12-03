# Coding-Harness V3 — Feature Specification

> **Product:** Coding-Harness  
> **Version:** V3 Terminal Experience Overhaul  
> **Status:** Proposed specification  
> **Primary target:** Full-screen, keyboard-first terminal application  
> **Reference point:** OpenCode-style interaction patterns, implemented as original Coding-Harness UX  
> **Repository:** `RAGHUTTAMA-DEV/Coding-Harness`

---

## 1. Product vision

Transform the current interactive REPL into a polished, full-screen terminal application for serious software-engineering work.

The current repository already contains substantial runtime capabilities: a model-agnostic agent loop, provider registry, MCP client and OAuth support, session persistence, repository intelligence, orchestration, guardrails, budgets, snapshots/checkpoints, observability, and a headless CLI. V3 must expose those capabilities through a coherent terminal experience instead of rebuilding them.

The terminal should feel like a developer application, not a chatbot prompt with ANSI decoration.

### Core principles

1. **Preserve the runtime.** The TUI is a presentation and interaction layer over the existing runtime.
2. **Keyboard-first.** Every important action must be discoverable and operable without a mouse.
3. **Fast and predictable.** No blocking full-screen redraws, surprise mode changes, or hidden destructive actions.
4. **Progressive disclosure.** Show useful summaries by default; reveal tool arguments, output, diffs, and diagnostics on demand.
5. **Safe by default.** Existing policy checks, approval flows, budgets, and workspace boundaries remain authoritative.
6. **Cross-platform.** Windows Terminal and PowerShell are first-class targets, alongside macOS and Linux.
7. **Headless remains independent.** The existing headless entry point must not depend on the TUI framework.

### Explicit non-goals for V3

- Replacing the agent loop.
- Replacing provider implementations.
- Rewriting session storage.
- Replacing MCP or OAuth implementations.
- Rebuilding orchestration or the task DAG.
- Introducing LangChain, LangGraph, or another agent framework.
- Adding a web frontend as a prerequisite.
- Copying OpenCode branding, logos, exact visual assets, or proprietary implementation.

---

## 2. Current repository baseline

The implementation agent must re-check the checked-out branch before making changes. The following is the baseline observed in the repository's `main` branch and README at the time this specification was prepared.

| Area | Existing location | V3 treatment |
|---|---|---|
| Interactive REPL | `src/cli/repl.ts` | Replace presentation loop with TUI entry/controller |
| Headless CLI | `src/cli/headless.ts` | Preserve as a separate entry point |
| Agent runtime | `src/agent.ts` | Reuse; add narrow typed event/API adapters only if required |
| Provider abstractions | `src/providers/` | Reuse `ProviderRegistry` and provider contracts |
| Session persistence | `src/session/sessionStore.ts` | Reuse append-only JSONL tree persistence |
| MCP | `src/mcp/` | Reuse registry, manager, client, auth and tool adapter |
| Guardrails | `src/guardrails/` | Reuse as source of truth for permissions |
| Permission UI integration | `src/permissions/` | Reuse/adapter; do not bypass |
| Snapshots/checkpoints | `src/snapshots/` | Reuse |
| Orchestration | `src/orchestration/` | Reuse |
| Context and mentions | `src/context/` | Reuse for `@` references and compaction |
| Repo intelligence | `src/repo/` | Reuse for file/symbol search |
| Runtime budgets/jobs | `src/runtime/` | Reuse |
| Event bus/replay | `src/observability/` | Reuse for activity timeline where appropriate |
| Tools | `src/tools/` | Reuse |
| Tests/evals | `src/tests/`, `src/evals/`, `evals/` | Preserve and extend |

### Important baseline caveats

- `package.json` currently starts the interactive experience with `bun run src/cli/repl.ts`; the `harness` binary currently points at the headless CLI.
- `src/cli/repl.ts` contains a large readline-driven interaction loop, direct terminal rendering, manually implemented selection UI, command branching, startup model selection, and agent event callbacks.
- The repository already has `src/providers/registry.ts`. Do not assume provider support is limited to the two legacy clients imported by the current REPL; inspect the current runtime and configuration paths before designing model selection.
- Session persistence is more capable than a flat list: the README describes append-only JSONL tree persistence, parent-pointer branching, deferred flush, and schema migrations. The session browser must preserve this behavior.
- Existing README claims must be verified against implementation and tests before being treated as guaranteed APIs.

---

## 3. User experience and application layout

### 3.1 Full-screen shell

On launch, the application enters the alternate screen and renders a stable full-screen layout.

Suggested layout:

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  CODING-HARNESS   project-name                         ● Ready   v3          │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  Conversation / activity timeline                                            │
│                                                                              │
│  You                                                                         │
│  Implement cursor-based pagination for the users endpoint.                  │
│                                                                              │
│  Harness · Build                                                             │
│  I’ll inspect the route, service, and database query before changing it.    │
│                                                                              │
│  ✓ grep "users" src/                                                        │
│  ✓ read src/routes/users.ts                                                 │
│  ◉ inspect pagination query                                                 │
│                                                                              │
│                                                                              │
├──────────────────────────────────────────────────────────────────────────────┤
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Ask Coding-Harness…                                                     │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│  @ files   / commands   ! shell                         Build · model-name  │
├──────────────────────────────────────────────────────────────────────────────┤
│  ~/project  ·  session abc123  ·  4 tools  ·  8.2k / 32k tokens  ·  Ctrl+P  │
└──────────────────────────────────────────────────────────────────────────────┘
```

This is a conceptual layout, not a requirement to reproduce exact pixel positions. The layout must adapt to terminal width and height.

### 3.2 Regions

1. **Header**
   - Product name/mark (small, not a huge ASCII banner).
   - Current project/workspace.
   - Runtime state: Ready, Thinking, Running tools, Waiting for approval, Interrupted, Error.
   - Optional version indicator.

2. **Main conversation viewport**
   - User and assistant messages.
   - Markdown rendering.
   - Tool execution groups.
   - Approval cards and diff summaries.
   - Scrollback and follow-output behavior.
   - Empty/welcome state when there is no conversation.

3. **Composer**
   - Multiline editor.
   - Placeholder and mode indicator.
   - File mention suggestions.
   - Slash command suggestions.
   - Shell mode indicator.
   - Prompt queue/steering state when the agent is active.

4. **Composer footer**
   - Context hints: `@ files`, `/ commands`, `! shell`.
   - Current agent and model.
   - Active editor state where useful.

5. **Status bar**
   - Current working directory.
   - Session short ID.
   - Agent/model.
   - Tool/turn state.
   - Token usage when known.
   - Keyboard shortcut hint.

6. **Overlay layer**
   - Command palette.
   - Session browser.
   - Model picker.
   - Agent picker.
   - MCP manager.
   - Help, theme, settings, approvals, and confirmation dialogs.

### 3.3 Responsive behavior

- At wide terminal sizes, allow an optional sidebar for sessions, changed files, or task activity.
- At narrow sizes, hide the sidebar and keep the conversation/composer usable.
- Do not truncate important approval details.
- Handle terminal resize without corrupting the screen or losing composer content.
- If terminal dimensions are too small, show a clear resize prompt rather than rendering broken controls.

---

## 4. Visual design system

### 4.1 Design direction

Use a restrained, professional dark theme by default. Avoid neon overload, giant banners, emoji-heavy output, excessive borders, and rainbow colors.

Suggested semantic palette (actual terminal colors should be theme-token driven):

| Token | Suggested role |
|---|---|
| `background` | Deep charcoal / near-black |
| `surface` | Slightly lighter charcoal |
| `surfaceElevated` | Dialog and selected panel background |
| `border` | Low-contrast neutral |
| `text` | Warm near-white |
| `textMuted` | Muted grey |
| `accent` | Soft blue or violet |
| `success` | Green |
| `warning` | Amber |
| `error` | Red |
| `info` | Blue/cyan |
| `diffAdd` | Green foreground/background tint |
| `diffRemove` | Red foreground/background tint |

### 4.2 Theme requirements

- All components consume semantic theme tokens; no component hardcodes ANSI color codes.
- Include at least `dark` and `light` themes if the TUI framework supports reliable color detection.
- Add a high-contrast option or ensure contrast is adequate.
- Respect `NO_COLOR` and terminals with limited color support.
- Persist theme selection in user-level configuration, not in the project source tree.
- Theme switching must update the whole UI immediately.

### 4.3 Typography and spacing

- Use terminal-native typography; do not depend on special fonts.
- Use consistent spacing scale.
- Keep headings modest.
- Use alignment and whitespace rather than drawing boxes around everything.
- Use Unicode symbols only where fallback behavior is acceptable; provide ASCII-safe equivalents.

---

## 5. Command system

### 5.1 Slash autocomplete

When the composer is empty and the user types `/`, open a command suggestion panel anchored above the composer.

Behavior:
- Filter commands as the user types.
- Match command name, aliases, and description.
- Keep the currently selected result visible.
- Up/Down moves selection.
- Enter selects or executes according to command argument requirements.
- Tab may complete the command name.
- Escape closes suggestions but preserves typed input.
- Backspace from `/` closes the panel when the prefix is gone.
- Unknown commands produce a concise error and show the closest valid commands.
- Commands with arguments display usage/help and may open an argument picker.
- Command execution must be routed through a registry, not an `if/else` chain.

Each command definition includes:
- Stable ID/name.
- Aliases.
- Description.
- Category.
- Argument schema/help.
- Availability predicate.
- Handler.
- Optional keyboard shortcut.
- Whether it is safe while an agent run is active.
- Whether confirmation is required.
- Whether it appears in the global action palette.

### 5.2 Global action palette

- Open with `Ctrl+P` by default.
- Search commands and contextual actions.
- Display action name, short description, and shortcut.
- Contextually disable unavailable actions with a reason.
- Never show an action that silently does nothing.
- Avoid conflicting with terminal/browser shortcuts where possible.
- Keybindings must be configurable.

### 5.3 Proposed command catalog

The list below is the desired product surface. Before implementing a command, inspect whether the underlying operation already exists. If not, mark it as planned and do not create a fake success path.

| Command | Purpose | Priority |
|---|---|---|
| `/help` | Open searchable help/shortcut dialog | P0 |
| `/new` | Create a new session | P0 |
| `/sessions` | Browse, search, resume, and switch sessions | P0 |
| `/models` | Browse and switch configured models/providers | P0 |
| `/agents` | Select an available agent/role | P0 |
| `/mcp` | Inspect and manage configured MCP servers | P0 |
| `/connect` | Configure provider/integration credentials through safe flow | P1 |
| `/mode` | Switch sequential/parallel tool execution if supported | P0 |
| `/compact` | Request session context compaction | P1 |
| `/details` | Toggle expanded tool arguments/results | P1 |
| `/editor` | Edit current draft in `$EDITOR`/`$VISUAL` | P1 |
| `/undo` | Revert last user turn and associated safe workspace changes | P1 |
| `/redo` | Restore a previously undone turn when supported | P1 |
| `/diff` | Open current workspace diff viewer | P1 |
| `/snapshot` | Create/list/compare/restore snapshots | P0 |
| `/checkpoint` | Create/list/restore conversation-aware checkpoints | P0 |
| `/theme` | Select theme | P1 |
| `/export` | Export current transcript to Markdown | P1 |
| `/init` | Generate/update project instructions after preview | P1 |
| `/status` | Show runtime, model, workspace, budget, and session status | P1 |
| `/debug` | Show diagnostic information with secrets redacted | P2 |
| `/clear` | Clear visible conversation only, with explicit semantics | P1 |
| `/exit` | Exit cleanly | P0 |
| `/btw` | Ask a side question using current context without appending it to the main conversation | P2 |
| `/fork` | Branch from a prior session message if SessionStore supports it | P2 |
| `/rename` | Rename current session if metadata support exists | P2 |
| `/project` | Switch workspace/project context | P2 |
| `/highlights` | Show release notes/changelog | P3 |

**Important:** `/clear` must not be an ambiguous alias for deleting persisted data. Define whether it clears the visible view, starts a new session, or deletes a session. Prefer `/new` for a new conversation and reserve deletion for a confirmed session action.

### 5.4 Command categories

- Session
- Model and agent
- Workspace
- Tools and execution
- MCP and integrations
- Appearance
- Help and diagnostics

### 5.5 Command registry behavior

- Registry is the single source of truth for command suggestions, help, and palette actions.
- Commands are registered during application bootstrap.
- Plugin/MCP-provided actions may register through a constrained extension API in a later phase.
- Duplicate names/aliases fail fast in development and are reported clearly in production.
- Command handlers receive typed application services; they must not import UI internals.

---

## 6. Keyboard interaction model

Use a leader key for global shortcuts to reduce collisions. Suggested default leader: `Ctrl+X`, inspired by common terminal application patterns. Keep direct shortcuts limited to safe, frequently used navigation.

| Shortcut | Action |
|---|---|
| `Ctrl+P` | Global action palette |
| `/` | Start slash command suggestions in composer |
| `@` | Start file/context mention suggestions |
| `!` at beginning of empty composer | Enter shell command mode |
| `Ctrl+X`, then `N` | New session |
| `Ctrl+X`, then `L` | Session browser |
| `Ctrl+X`, then `M` | Model picker |
| `Ctrl+X`, then `A` | Agent picker |
| `Ctrl+X`, then `E` | Open external editor |
| `Ctrl+X`, then `T` | Theme picker |
| `Ctrl+X`, then `C` | Compact context |
| `Ctrl+X`, then `U` | Undo last turn |
| `Ctrl+X`, then `R` | Redo |
| `Ctrl+X`, then `Q` | Quit |
| `Shift+Enter` | Insert newline |
| `Ctrl+J` | Insert newline fallback |
| `Escape` | Close current overlay / interrupt according to state |
| `PageUp` / `PageDown` | Scroll conversation |
| `Home` / `End` | Move cursor or scroll according to focus |
| `Tab` / `Shift+Tab` | Move focus or cycle agent only when context makes it unambiguous |

Keybinding requirements:
- Central keybinding manager.
- Configurable bindings.
- Conflict detection.
- Display bindings in help and command palette.
- Windows Terminal/PowerShell testing for Ctrl/Alt/Shift combinations.
- Do not rely on a shortcut if common terminal emulators cannot distinguish it reliably.

---

## 7. Session browser

### 7.1 Session list

`/sessions` opens an interactive browser, not plain console output.

Each row should show:
- Session title or generated fallback.
- Short session ID.
- Project/workspace path.
- Last activity timestamp.
- Message/turn count if cheaply available.
- Active marker.
- Optional branch/parent indicator.

Features:
- Search/filter.
- Sort recent-first.
- Switch/resume.
- Create new session.
- Rename session if metadata API supports it.
- Delete with confirmation.
- Show all projects vs current project.
- Empty state with a create-session action.
- Loading and error states.

### 7.2 Session correctness

- Use `SessionStore` as the source of truth.
- Preserve append-only JSONL tree semantics and branch pointers.
- Do not flatten branches into a linear transcript.
- Switching sessions must update both the active session ID and agent conversation state atomically from the UI's perspective.
- Save/flush the current session before switching when required by existing persistence semantics.
- Handle malformed or migrated sessions with a visible error and safe fallback.
- Never delete session files merely because a user selected “new session.”

### 7.3 Session tabs (later phase)

Tabs are a later feature, not a prerequisite for the first usable V3.
- Multiple open session views.
- Active tab indicator.
- Switch next/previous.
- Close tab without deleting session.
- Reopen last closed tab.
- Each tab retains its own session ID, workspace context, scroll position, and draft.
- Ensure only one run mutates a given session at a time unless runtime concurrency is explicitly supported.

---

## 8. Model and provider picker

- Read available provider/model definitions from `ProviderRegistry` and current configuration.
- Show provider, model ID, display name, capabilities, and configured/available status.
- Indicate current model.
- Search/filter.
- Group by provider.
- Show a clear setup action when credentials are missing.
- Never display API keys or secrets.
- Switching models must call the existing supported runtime method and persist selection through the existing configuration mechanism.
- If a model lacks tool calling or streaming capability, communicate the limitation before selection or disable incompatible agent modes.
- Handle provider health checks asynchronously without freezing the TUI.
- Keep a recent-model list if configuration supports it.

---

## 9. Agent/role picker

- Populate from the actual available agent/role definitions and orchestration role configs.
- Do not hardcode roles that do not exist.
- Display name, description, and relevant capability/mode.
- Clearly distinguish the primary interactive agent from delegated worker roles.
- Selecting a role must update the runtime's actual active agent configuration.
- Preserve guardrails and budgets when changing roles.
- Display the selected role in the composer footer and status bar.
- If a requested role is unavailable, explain why.

Suggested roles to expose only if they exist and are wired:
- Build
- Plan
- Explore
- Debug
- Review
- Test

---

## 10. Composer and prompt workflows

### 10.1 Multiline composer

- Real multiline input with cursor movement.
- `Shift+Enter` and `Ctrl+J` insert newline.
- Enter submits when not in a completion menu.
- Preserve draft on overlay open/close.
- Support paste of multiline text without accidentally submitting it.
- Show a subtle line/character count only when useful.
- Avoid imposing a low arbitrary prompt length.

### 10.2 `@` file references

- Typing `@` opens a file/context picker.
- Search workspace files using existing repo index/glob facilities where possible.
- Respect ignore rules and workspace jail.
- Show relative paths.
- Support selecting multiple files.
- Support line/range suffixes such as `@src/file.ts#10-35` if the context resolver can represent them.
- Insert a structured mention into the draft and resolve it through existing context infrastructure.
- Do not read entire large files into the UI just to show suggestions.
- Do not expose files outside the allowed workspace.

### 10.3 Shell mode

- `!` at the beginning of an otherwise empty composer enters shell mode.
- Show a visible shell-mode indicator.
- Execute through the existing guarded command/tool pathway, not raw unguarded child-process calls from the UI.
- Respect `CommandPolicy`, workspace restrictions, approval prompts, timeout/resource policies, and audit events.
- Render stdout/stderr in a collapsible block.
- Escape returns to normal prompt mode.
- Shell execution must not bypass the agent's existing permission model.

### 10.4 Input history and editor

- Up/Down navigates history only when cursor position and composer state make it safe.
- Do not steal arrow keys from multiline cursor navigation.
- `/editor` opens `$VISUAL` then `$EDITOR`, with a safe fallback if neither is set.
- Use a temporary file and clean it up reliably.
- Preserve the draft if the editor exits unsuccessfully.
- Handle Windows editor commands and paths.

### 10.5 While the agent is running

Support three distinct actions:
1. **Interrupt:** stop the active run using the existing interruption mechanism.
2. **Steer:** submit a message to the active run if the runtime supports it.
3. **Queue:** enqueue a prompt for after the current run.

Do not pretend these are interchangeable. Show the current behavior clearly. If queue/steering APIs do not exist, implement only the supported behavior and mark the others unavailable until runtime support is added.

---

## 11. Conversation and Markdown renderer

- Render user and assistant messages with clear visual hierarchy.
- Render Markdown headings, lists, blockquotes, inline code, fenced code blocks, links as readable text/URLs, and tables with graceful narrow-width fallback.
- Code blocks should show language where known.
- Long content must wrap without corrupting terminal cell width.
- Support copy where terminal clipboard integration is reliable; otherwise provide a selectable/export fallback.
- Avoid printing hidden/internal reasoning. Only render user-facing assistant content and explicitly supported, safe status summaries.
- Preserve message ordering and partial streaming updates.
- Handle Unicode grapheme width, emoji, combining marks, and CJK text correctly where supported.
- Keep rendering incremental; do not re-render the entire transcript on every token if avoidable.

---

## 12. Tool execution visualization

### 12.1 Tool cards

Represent each tool invocation as a compact activity block with:
- Tool name.
- Short human-readable summary.
- State: queued, running, succeeded, failed, denied, cancelled.
- Duration when known.
- Output preview.
- Expand/collapse state.
- Optional file path and changed-file indicator.

Example:

```text
  ✓ read_file  src/routes/users.ts                 42 ms
  ✓ grep       "cursor" src/                        18 ms
  ◉ run_command bun test                            Running…
```

### 12.2 Tool detail view

Expanded details may include:
- Sanitized arguments.
- Output/error.
- Truncation indicator.
- Exit code.
- Duration.
- Related files.
- Permission/approval result.

Security:
- Redact secrets before display and persistence.
- Treat tool/MCP output as untrusted content.
- Do not render raw control sequences from tool output.
- Escape terminal escape codes and sanitize ANSI sequences.
- Apply output size limits.
- Never let tool output inject fake UI controls.

### 12.3 Activity timeline

Use runtime events where possible rather than inventing a second execution state machine. If `EventBus` events do not expose enough information, add a typed adapter at the runtime boundary.

The TUI must represent:
- Agent started.
- Assistant text/thinking-status event (do not expose private chain-of-thought).
- Tool started.
- Tool completed/failed.
- Approval requested/decided.
- Context compacted.
- Subagent/task graph activity.
- Budget warning/limit.
- Run interrupted/completed.

---

## 13. Diff and approval experience

- Render unified diffs with additions/removals and file headers.
- Provide compact summary by default and expandable hunks.
- Preserve existing `PolicyEngine` and permission gate behavior.
- Approval dialog must identify:
  - Requested operation.
  - Target file/command.
  - Workspace.
  - Risk/reason.
  - Available decisions.
- Approval decisions must call the existing permission API.
- No UI path may auto-approve an operation unless the existing policy explicitly permits it.
- Support keyboard navigation and clear default focus.
- Destructive actions require explicit confirmation.
- Show denied operations as denied, not failed or successful.

---

## 14. MCP and integration manager

`/mcp` opens an interactive server manager.

Show:
- Server name/ID.
- Transport/type where known.
- Enabled/disabled state.
- Connection status.
- Discovered tool count.
- Last error.
- Authentication status without revealing tokens.

Actions:
- View server details.
- Connect/reconnect.
- Disconnect.
- Enable/disable.
- Refresh discovered tools.
- Inspect allowed/blocked/approval-required tool policy.
- Open OAuth flow using existing `src/mcp/auth.ts` and provider/browser flow where implemented.
- Remove/edit configuration only with confirmation and safe persistence.

Do not duplicate MCP connection or OAuth code inside the TUI.

---

## 15. Status, diagnostics, and settings

### `/status`

Show:
- App version.
- Current workspace.
- Session ID.
- Active agent.
- Provider/model.
- Execution mode.
- Token/context usage when known.
- Budget counters and limits when available.
- MCP connection summary.
- Current policy profile.
- Runtime state.

### `/debug`

Show sanitized diagnostics:
- Bun/runtime version.
- OS and architecture.
- Terminal dimensions and color capability.
- Config file locations (not secret values).
- Provider initialization status.
- MCP connection errors.
- Recent non-sensitive runtime errors.
- TUI renderer version.

### Settings

Persist user preferences in a user-level config directory:
- Theme.
- Keybindings.
- Sidebar visibility.
- Tool detail verbosity.
- Default agent/model where existing config supports it.
- Session list scope.
- Reduced motion/animation preference if applicable.

Do not store secrets in this UI preferences file. Use existing environment/config secret handling.

---

## 16. Accessibility and terminal compatibility

- Keyboard-only operation for all core flows.
- Clear focus indicator.
- Consistent Escape behavior.
- Avoid relying on color alone for status.
- Support reduced color and `NO_COLOR`.
- Avoid excessive animation.
- Support Windows Terminal and PowerShell as a release gate.
- Test cmd.exe only if it is an intended supported shell.
- Test macOS Terminal/iTerm2 and common Linux terminals.
- Handle Ctrl+C and terminal restoration safely.
- Restore cursor visibility, alternate screen, raw mode, and terminal state on normal exit and exceptions.
- On crash, attempt terminal cleanup before printing diagnostics.

---

## 17. Non-functional requirements

| Area | Requirement |
|---|---|
| Responsiveness | Input and overlay interactions remain responsive during model/tool work |
| Streaming | Assistant text and activity update incrementally |
| Memory | Avoid retaining duplicate rendered copies of large tool outputs |
| Reliability | TUI crashes must not corrupt session JSONL data |
| Safety | Existing policies/approvals remain authoritative |
| Compatibility | Headless CLI does not import TUI packages |
| Maintainability | No giant REPL file; UI components are small and typed |
| Testability | Components and state transitions can be tested without a real terminal |
| Configuration | User preferences survive restarts |
| Failure handling | Provider/MCP errors are visible but do not crash the UI |

---

## 18. Acceptance criteria

V3 is not complete until all P0 criteria pass.

### P0 — Required for first V3 release

- [ ] Launch enters a full-screen TUI and exits with terminal state restored.
- [ ] Existing headless CLI works without importing or initializing TUI packages.
- [ ] Existing agent runtime, tools, providers, MCP, policies, budgets, and session storage are reused.
- [ ] Multiline composer works with paste and cursor navigation.
- [ ] `/` suggestions filter and execute registered commands.
- [ ] `Ctrl+P` opens a searchable action palette.
- [ ] `/new` creates a new session without deleting the previous one.
- [ ] `/sessions` browses and resumes persisted sessions.
- [ ] `/models` lists configured models and switches through the existing provider abstraction.
- [ ] `/agents` only shows roles that are actually available.
- [ ] Tool events render with correct running/success/failure/denied states.
- [ ] Permission approval remains enforced.
- [ ] Resize, Ctrl+C, Escape, and exit do not corrupt terminal state.
- [ ] Existing test suite passes.

### P1 — Expected in the next increment

- [ ] `@` file autocomplete.
- [ ] Guarded `!` shell mode.
- [ ] MCP manager.
- [ ] Diff viewer and approval cards.
- [ ] Theme picker and persisted preferences.
- [ ] External editor.
- [ ] Export transcript.
- [ ] Tool detail toggle.
- [ ] Status/debug dialogs.

### P2 — Advanced experience

- [ ] Session tabs.
- [ ] Session branching UI.
- [ ] Prompt queue and steering, subject to runtime API support.
- [ ] Contextual sidebar.
- [ ] Side-question dialog.
- [ ] Additional command extensions.

---

## 19. Product quality bar

The finished experience should:
- Look intentional and consistent from startup through exit.
- Have no huge startup banner.
- Never print random ANSI output outside the renderer while the TUI is active.
- Have consistent spacing, typography, colors, and selection states.
- Make every command discoverable.
- Make sessions feel like first-class objects.
- Make model and agent switching obvious.
- Make tool execution understandable without flooding the conversation.
- Preserve the trust and safety properties of the existing runtime.

**Definition of done:** A developer can spend an entire coding session inside Coding-Harness without needing to fall back to the old REPL for normal operations, while headless automation continues to work independently.
