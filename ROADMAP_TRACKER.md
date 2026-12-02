# Coding-Harness — Feature Roadmap Tracker

> Tracking implementation progress against [FEATURE-ROADMAP (1).md](file:///c:/Users/raghu/OneDrive/Documents/Coding-harness/FEATURE-ROADMAP%20(1).md).
> Existing reliability & evaluation work is tracked in [IMPLEMENTATION_STATUS.md](file:///c:/Users/raghu/OneDrive/Documents/Coding-harness/IMPLEMENTATION_STATUS.md).

---

## Phase Overview

| Phase | Name | Status | Progress |
|---|---|---|:---:|
| **Phase 1** | Core Developer Experience | Completed | 100% |
| **Phase 2** | Repository Intelligence | Completed | 100% |
| **Phase 3** | Controlled Orchestration | Completed | 100% |
| **Phase 4** | Provider and MCP Ecosystem | Completed | 100% |
| **Phase 5** | Measurement and Advanced Capabilities | Completed | 100% |

---

## Phase 1 — Core Developer Experience (`src/tests/phase1.test.ts`)
- [x] Interactive diff preview and session approval (`src/guardrails/policyEngine.ts`, `src/permissions/permissionGate.ts`, `src/utils/diff.ts`)
- [x] Background shell jobs (`src/runtime/backgroundJobs.ts`, `src/tools/bash.ts`, `src/tools/jobs.ts`)
- [x] Read-before-edit & stale-file detection (`src/tools/fileState.ts`, `src/tools/read.ts`, `src/tools/edit.ts`, `src/tools/write.ts`, `src/agent.ts`)
- [x] Multi-edit & `replace_all` (`src/tools/edit.ts`)
- [x] Git status / diff / agent-safe rollback (`src/tools/git.ts`, `src/agent.ts`)

## Phase 2 — Repository Intelligence (`src/tests/phase2.test.ts`)
- [x] Incremental multi-language indexing (`src/repo/repoIndex.ts`, `src/agent.ts`)
- [x] Repository map (`src/repo/repoMap.ts`, `src/tools/repo.ts`)
- [x] Multi-language symbol outline & navigation (`src/repo/symbols.ts`, `src/tools/repo.ts`)
- [x] Language-agnostic diagnostics integration (`src/repo/diagnostics.ts`, `src/tools/repo.ts`)
- [x] Dependency-aware test selection (`src/repo/testSelector.ts`, `src/tools/repo.ts`)

## Phase 3 — Controlled Orchestration (`src/tests/phase3.test.ts`)
- [x] Persistent task graph (`src/orchestration/taskGraph.ts`, `src/tools/orchestration.ts`)
- [x] Specialized role configurations (`src/orchestration/roles.ts`)
- [x] Git worktree isolation for mutating workers (`src/orchestration/worktree.ts`)
- [x] Bounded worker scheduling & independent review/verification (`src/orchestration/orchestrator.ts`)

## Phase 4 — Provider and MCP Ecosystem (`src/tests/phase4.test.ts`)
- [x] Common provider contract & `harness.config.json` (`src/providers/types.ts`, `src/config/harnessConfig.ts`)
- [x] OpenAI-compatible adapter (`src/providers/openaiCompatible.ts`)
- [x] Anthropic adapter (`src/providers/anthropic.ts`)
- [x] Provider registry & capability-aware routing (`src/providers/registry.ts`, `src/providers/index.ts`)
- [x] MCP OAuth 2.1 & operational hardening (`src/mcp/auth.ts`, `src/mcp/toolAdapter.ts`, `src/mcp/types.ts`)

## Phase 5 — Measurement and Advanced Capabilities (`src/tests/phase5.test.ts`)
- [x] Cost and token budgets (`src/runtime/budgetManager.ts`)
- [x] Run history and replay (`src/observability/eventBus.ts`, `src/observability/replay.ts`)
- [x] Project engineering memory (`src/memory/projectMemory.ts`, `src/tools/memory.ts`, `src/tools/index.ts`)
- [x] 30-task benchmark dataset (`evals/datasets/coding-harness-v1/`)
- [x] Multi-model and ablation evaluation (`src/evals/ablationRunner.ts`)
- [x] CI benchmark reporting (`src/evals/reports/ciReporter.ts`, `.github/workflows/benchmark.yml`)
