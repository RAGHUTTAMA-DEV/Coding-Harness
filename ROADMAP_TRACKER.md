# Coding-Harness — Feature Roadmap Tracker

> Tracking implementation progress against [FEATURE-ROADMAP (1).md](file:///c:/Users/raghu/OneDrive/Documents/Coding-harness/FEATURE-ROADMAP%20(1).md).
> Existing reliability & evaluation work is tracked in [IMPLEMENTATION_STATUS.md](file:///c:/Users/raghu/OneDrive/Documents/Coding-harness/IMPLEMENTATION_STATUS.md).

---

## Phase Overview

| Phase | Name | Status | Progress |
|---|---|---|:---:|
| **Phase 1** | Core Developer Experience | Completed | 100% |
| **Phase 2** | Repository Intelligence | Completed | 100% |
| **Phase 3** | Controlled Orchestration | Planning | 0% |
| **Phase 4** | Provider and MCP Ecosystem | Pending | 0% |
| **Phase 5** | Measurement and Advanced Capabilities | Pending | 0% |

---

## Phase 1 — Core Developer Experience

**Status:** Completed

| # | Feature | Implemented Files | Status | Tests |
|---|---|---|---|---|
| 1.1 | Interactive diff preview and approval | `src/guardrails/policyEngine.ts`, `src/guardrails/types.ts`, `src/permissions/permissionGate.ts`, `src/utils/diff.ts` | Completed | `src/tests/phase1.test.ts` |
| 1.2 | Background shell jobs (`run_command`, `job_status`, `job_output`, `job_kill`) | `src/runtime/backgroundJobs.ts`, `src/tools/bash.ts`, `src/tools/jobs.ts`, `src/tools/index.ts`, `src/guardrails/policyEngine.ts`, `src/agent.ts` | Completed | `src/tests/phase1.test.ts` |
| 1.3 | Read-before-edit and stale-file detection | `src/tools/types.ts`, `src/tools/fileState.ts`, `src/tools/read.ts`, `src/tools/edit.ts`, `src/tools/write.ts`, `src/agent.ts` | Completed | `src/tests/phase1.test.ts`, `src/tests/verification.test.ts` |
| 1.4 | Multi-edit and `replace_all` | `src/tools/edit.ts` | Completed | `src/tests/phase1.test.ts` |
| 1.5 | Git status / diff / agent-safe rollback workflow | `src/tools/git.ts`, `src/tools/index.ts`, `src/tools/types.ts`, `src/guardrails/policyEngine.ts`, `src/agent.ts` | Completed | `src/tests/phase1.test.ts` |

### Phase 1 Acceptance Criteria
- [x] Diff preview shows file path, `+`/`-` line counts, optional reason, and supports `approve`, `reject`, and `approve-for-session` integrated with `PolicyEngine` and recorded on `EventBus`.
- [x] Background shell jobs return a stable `jobId`, stream stdout/stderr with bounded pagination, track lifecycle states (`running`, `completed`, `failed`, `timed_out`, `cancelled`), terminate full process trees, and follow the same sandbox/policy rules.
- [x] `read_file` records `contentHash` + `mtimeMs` in `readFiles`; `edit_file` and overwriting `write_file` enforce read-before-edit and detect stale/externally modified files before writing atomically.
- [x] `edit_file` supports `replace_all` (with occurrence count) and atomic multi-hunk `edits[]` in one call.
- [x] Git tools (`git_status`, `git_diff`, `git_rollback`) inspect repo state safely and roll back only agent-owned changes without clobbering pre-existing user modifications.
- [x] Regression tests added for all 5 features and verified with `bun test`.

---

## Phase 2 — Repository Intelligence

**Status:** Completed

| # | Feature | Implemented Files | Status | Tests |
|---|---|---|---|---|
| 2.1 | Incremental indexing | `src/repo/repoIndex.ts`, `src/agent.ts` | Completed | `src/tests/phase2.test.ts` |
| 2.2 | Repository map (`repo_map`) | `src/repo/repoMap.ts`, `src/tools/repo.ts`, `src/tools/index.ts` | Completed | `src/tests/phase2.test.ts` |
| 2.3 | Multi-language symbol outline & navigation | `src/repo/symbols.ts`, `src/tools/repo.ts` | Completed | `src/tests/phase2.test.ts` |
| 2.4 | Language-agnostic diagnostics integration (`diagnostics`) | `src/repo/diagnostics.ts`, `src/tools/repo.ts` | Completed | `src/tests/phase2.test.ts` |
| 2.5 | Dependency-aware test selection (`select_tests`) | `src/repo/testSelector.ts`, `src/tools/repo.ts` | Completed | `src/tests/phase2.test.ts` |

---

## Phase 3 — Controlled Orchestration

**Status:** Planning (awaiting plan approval)

| # | Feature | Target Files | Status | Tests |
|---|---|---|---|---|
| 3.1 | Persistent task graph | `src/orchestration/taskGraph.ts`, `src/tools/orchestration.ts` | Pending | - |
| 3.2 | Specialized role configurations | `src/orchestration/roles.ts` | Pending | - |
| 3.3 | Bounded worker scheduling | `src/orchestration/orchestrator.ts`, `src/tools/orchestration.ts` | Pending | - |
| 3.4 | Git worktree isolation for mutating workers | `src/orchestration/worktree.ts`, `src/tools/orchestration.ts` | Pending | - |
| 3.5 | Independent review and verification | `src/orchestration/orchestrator.ts`, `src/tools/index.ts` | Pending | - |

---

## Phase 4 — Provider and MCP Ecosystem

**Status:** Pending

- [ ] 4.1 Provider registry and configuration (`harness.config.json`)
- [ ] 4.2 OpenAI-compatible adapter
- [ ] 4.3 Anthropic adapter
- [ ] 4.4 Capability-aware model routing
- [ ] 4.5 MCP OAuth and operational hardening

---

## Phase 5 — Measurement and Advanced Capabilities

**Status:** Pending

- [ ] 5.1 Cost and token budgets
- [ ] 5.2 Run history and replay
- [ ] 5.3 Project engineering memory
- [ ] 5.4 30–50 task benchmark
- [ ] 5.5 Multi-model and ablation evaluation
- [ ] 5.6 CI benchmark reporting
