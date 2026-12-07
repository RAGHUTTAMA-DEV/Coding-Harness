# 🛸 Coding-Harness

An advanced, autonomous, model-agnostic AI software engineering runtime built from scratch in TypeScript and running under **Bun**.

It natively orchestrates tool-calling, multi-layered context memory, tree-structured session persistence, repository intelligence, worktree-isolated multi-agent workflows, policy guardrails, cost budgets, and benchmark evaluation without relying on external agent frameworks.

---

## 📹 Demo

> 🎬 **Watch Coding Harness in Action**:

<video src="https://github.com/user-attachments/assets/3f5fd0eb-9492-4636-aeab-4bb0e74cddf1" controls width="100%"></video>

[🎥 Watch Demo Video](https://github.com/user-attachments/assets/3f5fd0eb-9492-4636-aeab-4bb0e74cddf1)

---

## 📋 Table of Contents

- [✨ Features](#-features)
- [🏗️ High-Level Architecture](#️-high-level-architecture)
- [🧠 Context & Engineering Memory](#-context--engineering-memory)
- [💾 Session Management & Tree Persistence](#-session-management--tree-persistence)
- [🛠️ Tool Ecosystem](#️-tool-ecosystem)
- [🤖 Multi-Provider LLM Support & Configuration](#-multi-provider-llm-support--configuration)
- [🔌 MCP Ecosystem & Hardening](#-mcp-ecosystem--hardening)
- [🚀 Execution Modes](#-execution-modes)
- [🚦 Guardrails, Approvals & Budgets](#-guardrails-approvals--budgets)
- [📊 Observability, Replay & Benchmarks](#-observability-replay--benchmarks)
- [⚡ Quick Start](#-quick-start)
- [📁 Repository Structure](#-repository-structure)

---

## ✨ Features

- **💻 Full-Screen V3 Terminal UI, Legacy REPL & Headless Mode**:
  - **V3 TUI** (`src/cli/tui.ts`, `src/tui/`): Built on OpenTUI + SolidJS with alternate-screen rendering, multiline composer (`Shift+Enter`/`Ctrl+J`), `/` command + argument autocomplete, `Ctrl+P` action palette, `@` file mentions (`@path#start-end`), guarded `!` shell mode, `/cd` workspace switching, session browser & tabs, model/agent pickers, diff viewer, approval cards, MCP manager, dark/light/`NO_COLOR` themes, and responsive sidebar.
  - **Legacy REPL** (`src/cli/repl.ts`) via `bun run start:legacy`.
  - **Headless CLI** (`src/cli/headless.ts`) via `bun run headless` (zero TUI dependencies) with structured JSON output.
- **📝 Safe File Editing & Diff Approval**:
  - Read-before-edit tracking with SHA-256 stale-file conflict detection and atomic writes.
  - Multi-hunk atomic `edits[]`, `replace_all` with occurrence counts, and range-targeted editing (`startLine`/`endLine`) with ±10 line drift recovery.
  - Colored unified diff previews (`+N / -M`) with `[y]es / [n]o / [s]ession` approval integrated into `PolicyEngine`.
- **🖥️ Background Shell Jobs & Git Workflow**:
  - Foreground and background `run_command` (`jobId`, streaming stdout/stderr pagination via `job_status` / `job_output`, process-tree termination via `job_kill`).
  - Git-aware `git_status`, `git_diff`, and agent-safe `git_rollback` that preserves pre-existing user work.
- **🧭 Multi-Language Repository Intelligence**:
  - Incremental disk-cached workspace index (`.harness/repo-index.json`) supporting TypeScript/JavaScript, Python, Go, Rust, and generic metadata fallback.
  - Architectural `repo_map`, `symbol_outline`, `symbol_search`, `find_definition`, `find_references`, language-agnostic `diagnostics`, and dependency-aware `select_tests`.
- **🧩 Controlled Multi-Agent Orchestration**:
  - Persistent task DAGs (`.harness/task-graphs/`), 6 specialized role configs (`planner`, `explorer`, `coder`, `reviewer`, `tester`, `debugger`), bounded concurrency, and isolated Git worktrees for mutating workers with conflict detection and independent review gates.
- **🤖 Provider-Agnostic Runtime**:
  - `ProviderRegistry` + `harness.config.json` supporting **Ollama**, **Gemini**, **OpenAI-compatible** endpoints (OpenAI, OpenRouter, vLLM, LM Studio, DeepSeek), and **Anthropic**, with capability-aware task routing.
- **🛡️ Guardrails, Budgets & Observability**:
  - `PolicyEngine` (path jail, command/network policies, secret redaction), `BudgetManager` (iteration, tool, token, and `maxCostUsd` tracking), JSONL `EventBus`, and `RunReplayer`.
- **📈 30-Task Benchmark & Ablation Suite**:
  - `coding-harness-v1` (30 tasks across bug-fix, feature, multi-file, refactor, testing, build-type, repo-navigation, recovery, and security), `AblationRunner`, and `CiBenchmarkReporter`.

---

## 🏗️ High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                          CLI Layer                               │
│  V3 TUI (tui.ts) │ Legacy REPL (repl.ts) │ Headless (headless.ts)│
└─────────┬───────────────────┬────────────────────────┬───────────┘
          │                   │                        │
 ┌────────▼───────────────────▼────────┐               │
 │  TUI Controller & Adapters (src/tui)│               │
 │  - Commands, Palette, Pickers, Tabs │               │
 └──────────────────┬──────────────────┘               │
                    │                                  │
           ┌────────▼──────────────────────────────────▼──┐
           │                 Agent Core                   │
           │               (src/agent.ts)                 │
           └──────────────────────┬───────────────────────┘
                                  │
       ┌──────────────────────────┼──────────────────────────┐
       │                          │                          │
┌──────▼─────────┐       ┌────────▼────────┐       ┌─────────▼────────┐
│ ContextManager │       │   Snapshots &   │       │  PolicyEngine &  │
│ & ProjectMemory│       │   Checkpoints   │       │  BudgetManager   │
│ - Compaction   │       │  (src/snapshots)│       │ - Guardrails/Cost│
└──────┬─────────┘       └────────┬────────┘       └─────────┬────────┘
       │                          │                          │
       └──────────────────────────┼──────────────────────────┘
                                  │
                         ┌────────▼────────┐
                         │  Tool Registry  │
                         │ FS / Shell / Git│
                         │ MCP / Subagent  │
                         └────────┬────────┘
                                  │
┌─────────────────────────────────▼────────────────────────────────┐
│                  ProviderRegistry & ChatModelClient              │
│   Ollama  │  Gemini  │  OpenAI-Compatible  │  Anthropic          │
└──────────────────────────────────────────────────────────────────┘
```

---

## 🧠 Context & Engineering Memory

- **File Staleness Tracking & Tombstoning** (`src/context/contextManager.ts`): Invalidates superseded `read_file` results in conversation history after edits or shell-mediated changes.
- **Microcompaction & LLM Summarization** (`src/context/compaction.ts`): Deduplicates redundant tool calls before every turn and folds older turns into a structured summary when effective tokens exceed the model-aware threshold (`client.getContextWindow() * 0.75`).
- **Workspace Instructions (`AGENT.md`) & Project Engineering Memory (`src/memory/projectMemory.ts`)**: Stores repository-scoped verified facts (`.harness/memory.json`) with source, timestamps, staleness revalidation, and secret rejection via `memory_read`, `memory_write`, and `memory_delete`.

---

## 💾 Session Management & Tree Persistence

Session persistence (`src/session/sessionStore.ts`) uses an append-only JSONL tree format stored in `~/.harness/agent/session/--<encoded-cwd>--/<sessionId>.jsonl` (or `HARNESS_SESSIONS_DIR`):
- Parent-pointer branching (`branch()`, `branchWithSummary()`, `resetLeaf()`).
- Deferred disk flushing on first assistant output.
- Automatic schema migrations (`v1 → v2 → v3`) and session discovery/resume in the REPL.

---

## 🛠️ Tool Ecosystem

Built-in tools registered in `src/tools/index.ts`:

| Category | Tools |
|---|---|
| **Filesystem** | `read_file`, `write_file`, `edit_file` (multi-hunk `edits[]` & `replace_all`), `glob`, `grep`, `check_syntax` |
| **Shell & Jobs** | `run_command` (foreground & `background: true`), `job_status`, `job_output`, `job_kill` |
| **Git & Checkpoints** | `git_status`, `git_diff`, `git_rollback` (agent-owned changes only), `create_checkpoint`, `rollback_checkpoint`, `list_checkpoints` |
| **Repo Intelligence** | `repo_map`, `symbol_outline`, `symbol_search`, `find_definition`, `find_references`, `diagnostics`, `select_tests` |
| **Orchestration** | `dispatch_subagent`, `task_graph_create`, `task_graph_status`, `task_graph_update`, `dispatch_worker`, `integrate_worker` |
| **Memory & Todos** | `memory_read`, `memory_write`, `memory_delete`, `todo_read`, `todo_write` |

---

## 🤖 Multi-Provider LLM Support & Configuration

All providers implement `ChatModelClient` (`src/providers/types.ts`) with normalized streaming, tool calling, `ProviderCapabilities`, `ProviderError` retry classification, and token/cache usage reporting:

1. **Ollama** (`src/providers/ollama.ts`) — Local streaming & thinking extraction.
2. **Gemini** (`src/providers/gemini.ts`) — Google Generative AI REST/SSE streaming with `thought_signature` handling.
3. **OpenAI-Compatible** (`src/providers/openaiCompatible.ts`) — OpenAI, OpenRouter, vLLM, LM Studio, DeepSeek, and custom `baseUrl` endpoints.
4. **Anthropic** (`src/providers/anthropic.ts`) — `/v1/messages` SSE streaming, `tool_use`/`tool_result`, and prompt caching metrics.

Non-secret configuration can be placed in `harness.config.json` (loaded via `src/config/harnessConfig.ts` and `ProviderRegistry` in `src/providers/registry.ts`); API keys are read strictly from environment variables (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).

---

## 🔌 MCP Ecosystem & Hardening

- **Stdio Client & Registry** (`src/mcp/client.ts`, `src/mcp/serverRegistry.ts`, `src/mcp/manager.ts`): Connects to MCP servers configured in `.mcp.json` with reconnects and timeouts.
- **OAuth 2.1 & Tool Hardening** (`src/mcp/auth.ts`, `src/mcp/toolAdapter.ts`): PKCE + refresh-token lifecycle, per-server `allowedTools` / `blockedTools` / `requireApprovalTools`, collision-safe namespacing, `SecretScanner` redaction, `[Untrusted MCP Output]` framing, and structured audit events.

---

## 🚀 Execution Modes

- **Full-Screen V3 TUI** (`bun start` or `bun run tui`):
  - Target any directory: `bun run tui -- --cwd "C:\path\to\project"` (or run `bun "<repo>/src/cli/tui.ts"` from inside that directory).
  - **Shortcuts**: `Ctrl+P` command palette, `/` slash commands + argument autocomplete, `@` file mentions, `!` guarded shell mode, `Shift+Enter`/`Ctrl+J` newline, `Esc` close overlay/interrupt, `Ctrl+C` interrupt/exit.
  - **Commands**: `/help`, `/new`, `/sessions`, `/models`, `/agents`, `/mode`, `/cd`, `/snapshot`, `/checkpoint`, `/diff`, `/details`, `/editor`, `/mcp`, `/theme`, `/compact`, `/clear`, `/export`, `/tab`, `/sidebar`, `/btw`, `/status`, `/debug`, `/exit`.
- **Legacy Readline REPL** (`bun run start:legacy`): Original `src/cli/repl.ts` interactive prompt.
- **Headless CLI** (`bun run headless -- --task "..." --cwd "..."`): Non-interactive execution with structured JSON output and zero TUI dependencies.

---

## 🚦 Guardrails, Approvals & Budgets

- **PolicyEngine** (`src/guardrails/policyEngine.ts`): Enforces `PathPolicy` (workspace jail & sensitive file protection), `CommandPolicy`, `NetworkPolicy`, `ResourcePolicy`, and `SecretScanner` across `read-only`, `workspace-write`, `trusted`, and `untrusted` profiles.
- **Interactive Diff Approval**: Displays file diff previews with `+`/`-` stats and supports `[y]es`, `[n]o`, and `[s]ession` approvals.
- **BudgetManager** (`src/runtime/budgetManager.ts`): Enforces iteration, tool-call, elapsed-time, token, file-change, delegation-depth, and `maxCostUsd` limits with per-model usage and pricing tables.

---

## 📊 Observability, Replay & Benchmarks

- **EventBus & RunReplayer** (`src/observability/eventBus.ts`, `src/observability/replay.ts`): Persists redacted JSONL run events to `.harness/events/<runId>.jsonl` and reconstructs run timelines in `inspection_only` mode without re-executing side effects.
- **30-Task Benchmark & CI Reporting** (`evals/datasets/coding-harness-v1/`, `src/evals/ablationRunner.ts`, `src/evals/reports/ciReporter.ts`, `.github/workflows/benchmark.yml`): Evaluates multi-model and feature-ablation matrices and outputs Markdown + JSON CI reports.

---

## ⚡ Quick Start

### Prerequisites

1. Install **Bun** (v1.3.14+ recommended for OpenTUI):
   ```powershell
   powershell -c "irm bun.sh/install.ps1 | iex"
   ```
2. Install **Ollama** (optional if using cloud API keys):
   ```bash
   ollama pull qwen3:14b
   ollama serve
   ```
3. Configure API keys in `.env` or `src/.env`:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   # OPENAI_API_KEY=your_openai_key_here
   # ANTHROPIC_API_KEY=your_anthropic_key_here
   ```

### Installation & Running

```bash
git clone https://github.com/raghuttama-dev/Coding-harness.git
cd Coding-harness
bun install
bun start
```

Run against another project directory:

```powershell
bun run tui -- --cwd "C:\path\to\your-project"
```

### Running Tests

```bash
bun test src/tui/tests
bun test src/tests
```

---

## 📁 Repository Structure

```
Coding-harness/
├── src/
│   ├── agent.ts                  # Core execution loop, steering, and turn orchestrator
│   ├── cli/                      # V3 TUI (tui.ts), bootstrap, legacy REPL, headless, eval/mcp/snapshot CLIs
│   ├── tui/                      # V3 OpenTUI + SolidJS UI (components, overlays, commands, services, theme, tests)
│   ├── config/                   # harness.config.json loader & secret stripping
│   ├── context/                  # ContextManager, compaction, and @mention resolver
│   ├── evals/                    # TaskLoader, EvalRunner, evaluators, AblationRunner, CiReporter
│   ├── guardrails/               # PolicyEngine, Path/Command/Network/Resource/SecretScanner
│   ├── mcp/                      # MCP client, server registry, OAuth 2.1, hardened tool adapter
│   ├── memory/                   # ProjectMemory (.harness/memory.json) with revalidation
│   ├── observability/            # JSONL EventBus & inspection-only RunReplayer
│   ├── permissions/              # PermissionGate fallback & diff preview prompts
│   ├── providers/                # Ollama, Gemini, OpenAI-compatible, Anthropic, ProviderRegistry
│   ├── runtime/                  # BudgetManager
│   ├── session/                  # Append-only JSONL tree SessionStore
│   ├── snapshots/                # Git/file workspace snapshots & rollback
│   ├── tools/                    # Built-in tools (FS, shell, git/checkpoint, subagent, memory, todo)
│   └── tests/                    # Core runtime unit & integration test suites
├── evals/datasets/coding-harness-v1/ # 30-task benchmark dataset & manifest
├── .github/workflows/benchmark.yml   # CI test & benchmark workflow
├── FEATURE-ROADMAP (1).md        # Product and feature roadmap
├── ROADMAP_TRACKER.md            # Phase 1–5 completion tracker
├── package.json
└── tsconfig.json
```

---

## 📜 License

MIT License. Built for autonomous AI agent research and development.
