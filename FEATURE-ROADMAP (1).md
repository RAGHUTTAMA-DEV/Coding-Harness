# Coding-Harness --- Product and Feature Roadmap

> **Product direction:** Build a reliable, secure, model-agnostic
> software engineering runtime that can understand a repository, plan
> and execute code changes, verify its work, and recover from
> long-running tasks.
>
> This roadmap deliberately prioritizes a small number of high-value
> capabilities over feature count. Complete the reliability work in
> `PRODUCTION-RELIABILITY-ROADMAP.md` before enabling advanced
> concurrency or unattended execution.

## 1. Product principles

1.  **Correctness over autonomy:** the agent must verify changes rather
    than merely claim completion.
2.  **User control:** show meaningful changes, preserve user work and
    require approval for risky actions.
3.  **Explicit execution:** workspaces, permissions, budgets and
    cancellation are passed through explicit context.
4.  **Recoverability:** long tasks can be inspected, paused, resumed or
    safely abandoned.
5.  **Model independence:** providers expose capabilities instead of
    pretending every model behaves identically.
6.  **Small composable runtime:** reuse the existing agent loop,
    verification, guardrails, recovery, snapshots and MCP foundations
    where they work.
7.  **Measurable progress:** evaluate features against repeatable tasks
    and baseline metrics.

## 2. Core coding experience

### 2.1 Interactive diff preview and approval

Before applying a meaningful file change:

-   Generate a unified diff.
-   Show changed files, additions/deletions and relevant context.
-   Support approve, reject and approve-for-session decisions.
-   Allow review of individual files/hunks where practical.
-   Explain the reason for a change.
-   Revalidate the target file before applying the patch.
-   Detect conflicts if the file changed after the diff was generated.
-   Preserve a rollback path through snapshots or Git.
-   Record the decision in the run event stream.

Approval must be integrated with the policy engine. Do not create a
second permission system with conflicting rules.

**Initial scope:** terminal-friendly colored diff and approval prompt. A
graphical approval UI can be added later without changing the underlying
approval contract.

### 2.2 Better file editing

Add focused improvements to the existing editing tools:

-   Multi-hunk edits in one operation.
-   `replace_all` with explicit opt-in and occurrence count.
-   Context-aware patch application.
-   Read-before-edit tracking.
-   Content-hash/version checks to detect stale reads.
-   Conflict detection when a user or another process changes a file.
-   Clear patch failure diagnostics.
-   Atomic writes where appropriate.
-   Preserve file encoding and line endings when possible.

Do not force every edit to require a separate approval if the active
permission profile already authorizes it. Risky or external changes
should still follow policy.

### 2.3 Background shell jobs

Support long-running commands without blocking the agent loop.

Suggested tools:

-   `run_command` with foreground/background mode.
-   `job_status`.
-   `job_output`.
-   `job_kill`.

Requirements:

-   Return a stable `jobId`.
-   Stream stdout and stderr.
-   Track running, completed, failed, timed-out and cancelled states.
-   Support output limits and pagination.
-   Terminate the full process tree.
-   Associate jobs with their run and workspace.
-   Apply the same sandbox, environment and approval policy as
    foreground commands.
-   Allow the agent to continue other independent work while a job runs.

Initial use cases: development servers, watchers, test suites, builds
and long-running scripts.

### 2.4 Git-aware workflow

Provide safe Git capabilities:

-   Inspect status, diff, branches and recent commits.
-   Detect pre-existing user modifications before the run.
-   Create and manage branches/worktrees when authorized.
-   Show a final change summary.
-   Detect merge conflicts before integrating worker changes.
-   Create commits only with explicit authorization or an approved
    policy.
-   Export patches.
-   Roll back agent-owned changes without discarding unrelated user
    work.

Never reset, clean, checkout over or overwrite user changes silently.

## 3. Repository intelligence

Build practical repository understanding rather than an expensive,
always-on indexing system.

### 3.1 Repository map

-   Identify languages, package managers and project entry points.
-   Map source directories, tests, configuration and build scripts.
-   Identify important modules and dependency relationships.
-   Summarize conventions and architecture.
-   Cache results per repository and refresh incrementally.

### 3.2 Symbol navigation and diagnostics

Integrate existing language tooling where possible instead of
implementing complete language servers.

Useful capabilities:

-   File outline and symbol search.
-   Go-to-definition.
-   Find references.
-   Type and compiler diagnostics.
-   Hover/type information where available.
-   Workspace symbol search.

Start with TypeScript/JavaScript support and add languages based on
actual user demand and available language servers.

### 3.3 Dependency-aware test selection

-   Map tests to source files and modules.
-   Identify tests likely affected by a change.
-   Run focused tests first for fast feedback.
-   Run the full relevant suite before completion.
-   Fall back to the full suite when dependency information is
    incomplete.
-   Never claim full verification after running only a small selected
    subset.

## 4. Planning and multi-agent orchestration

### 4.1 Persistent task graph

Represent larger tasks as a graph of work items:

-   Task description and completion criteria.
-   Dependencies and blockers.
-   Owner/agent.
-   Status and retry count.
-   Workspace/branch.
-   Time, token and cost budget.
-   Verification result.

Support queued, running, blocked, completed, failed and cancelled
states.

Allow the planner to revise the graph when discoveries invalidate the
original plan. Preserve completed work and explain replanning decisions.

### 4.2 Small set of specialized agents

Start with six roles:

  -----------------------------------------------------------------------
  Role                                Responsibility
  ----------------------------------- -----------------------------------
  Planner                             Break a user request into tasks,
                                      dependencies and acceptance
                                      criteria.

  Explorer                            Inspect repository structure,
                                      relevant code and existing
                                      conventions.

  Coder                               Implement an assigned task within
                                      its workspace and permissions.

  Reviewer                            Independently review the resulting
                                      diff for correctness, regressions
                                      and maintainability.

  Tester                              Run relevant tests and report
                                      concrete results.

  Debugger                            Diagnose failures and propose or
                                      implement bounded fixes.
  -----------------------------------------------------------------------

These are role configurations, not six permanently running agents. The
orchestrator should create only the workers needed for a task.

### 4.3 Safe parallel work

-   Parallelize independent exploration and read-only work freely within
    budgets.
-   Use isolated Git worktrees/branches for parallel mutating workers.
-   Assign file ownership or explicit write scopes to workers.
-   Avoid simultaneous writes to the same files.
-   Integrate worker changes through conflict detection, review and
    tests.
-   Bound concurrency, recursion depth, iterations, tokens, time and
    cost.
-   Propagate cancellation to all descendants.
-   Require the parent orchestrator to validate worker output before
    declaring success.

**Do not implement parallel mutating agents against one shared working
tree.**

### 4.4 Verification-driven completion

Keep the existing verification-driven loop and strengthen its completion
contract.

A task is complete only when:

-   Required changes are present.
-   Relevant syntax/type/build checks pass where applicable.
-   Relevant tests pass.
-   The final diff has been inspected.
-   No unresolved tool or verification failures are hidden.
-   Any skipped checks are clearly reported.

For failed verification, the agent may diagnose and retry within its
remaining budget. It must not loop indefinitely or claim success after
exhausting its budget.

## 5. Providers and model configuration

### 5.1 Provider registry

Move hardcoded model lists out of CLI/headless code and into a provider
registry plus configuration.

Initial providers:

1.  Ollama.
2.  Gemini.
3.  OpenAI-compatible APIs.
4.  Anthropic.

OpenAI-compatible support can cover compatible endpoints such as OpenAI,
OpenRouter, vLLM, LM Studio and DeepSeek, subject to each endpoint's
actual capabilities.

### 5.2 Common provider contract

Normalize:

-   Streaming text and tool calls.
-   Cancellation and timeouts.
-   Token usage and context-window metadata.
-   Tool-call IDs and result correlation.
-   Structured output where supported.
-   Retryable versus non-retryable errors.
-   Provider/model capability discovery.

Expose capability flags for tool calling, streaming, vision, structured
output, prompt caching and context size. Do not assume all models
support all capabilities.

### 5.3 Configuration

Use a documented `harness.config.json` for non-secret configuration:

-   Default provider and model.
-   Per-task model overrides.
-   Context and generation settings.
-   Provider endpoint and capability overrides.
-   Execution and permission profiles.
-   Budget defaults.

Read credentials from environment variables or secure credential
storage. Never commit API keys or print them in logs.

## 6. MCP ecosystem

Build on existing MCP support.

Prioritized improvements:

-   OAuth 2.1 authorization and refresh-token lifecycle.
-   Per-server and per-tool permission policies.
-   Server health checks and reconnect behavior.
-   Connection and tool-call timeouts.
-   Tool namespacing and collision handling.
-   Schema validation and clear error reporting.
-   Enable/disable controls per server.
-   Resource and prompt support where they materially help coding
    workflows.
-   Audit events for external tool calls.

Treat MCP output as untrusted input. Tool results must not be allowed to
silently change system policy or grant additional permissions.

## 7. Budgets, cost and performance

Introduce a unified `BudgetManager` for:

-   Maximum iterations.
-   Maximum tool calls.
-   Maximum elapsed time.
-   Maximum input/output tokens where available.
-   Maximum estimated cost (`maxCostUsd`).
-   Maximum child-agent count and delegation depth.

Track per-provider/model:

-   Input and output tokens.
-   Cache-read/cache-write tokens when the provider reports them.
-   Pricing configuration and estimated cost.
-   Request latency and first-token latency.
-   Tool execution duration.
-   Cost per successful task.

Pricing must be configurable and timestamped because provider prices
change. Label estimates as estimates; do not invent missing token usage
or cache metrics.

Performance improvements should focus on measurable bottlenecks:
unnecessary context, repeated repository scans, redundant tool calls,
slow tests and provider latency.

## 8. Run history, replay and engineering memory

### 8.1 Run replay

Use the structured event stream to support:

-   Inspecting a run timeline.
-   Viewing model requests and tool outcomes with sensitive data
    redacted.
-   Reviewing approvals and guardrail decisions.
-   Inspecting checkpoints and verification results.
-   Replaying deterministic local events for debugging.

Replay must not blindly re-execute external side effects. Distinguish
inspection/reconstruction from actual execution.

### 8.2 Project engineering memory

Store useful, project-scoped information:

-   Architecture decisions.
-   Build/test commands.
-   Code conventions.
-   Important module relationships.
-   Known pitfalls and previous verified fixes.

Requirements:

-   Keep memory scoped to a repository/project.
-   Record source and timestamp for remembered facts.
-   Revalidate facts against the current repository before relying on
    them.
-   Allow correction and deletion.
-   Avoid storing secrets or unnecessary personal data.
-   Prefer concise verified facts over large unstructured transcripts.

## 9. Evaluation and benchmarks

### 9.1 Benchmark dataset

Expand the initial benchmark to approximately 30--50 well-defined tasks
over time. Include:

-   Small bug fixes.
-   Feature additions.
-   Multi-file changes.
-   Refactoring with regression constraints.
-   Test-writing tasks.
-   Build/type errors.
-   Dependency and configuration changes.
-   Tasks requiring repository exploration.
-   Ambiguous requirements requiring clarification.
-   Interrupted or long-running tasks.
-   Tool/provider failures.
-   Malicious instructions and permission-boundary tests.

Each task should include a clean starting repository, clear success
criteria, reproducible setup and independent verification.

### 9.2 Metrics

Track:

-   Task success rate.
-   Tests passed and regression rate.
-   First-attempt success.
-   Verification quality.
-   Tool-call success/failure rate.
-   Recovery success.
-   Human approval/intervention count.
-   Median and p95 completion time.
-   Token use and estimated cost per successful task.

### 9.3 Multi-model and ablation testing

Compare providers/models on the same tasks and configuration.

Run controlled ablations to measure the impact of features such as:

-   Repository map.
-   Context compaction strategy.
-   Planning.
-   Reviewer agent.
-   Test selection.
-   Memory.
-   Parallel workers.

Record harness commit, benchmark version, model/provider and
configuration for every result. Do not compare runs with materially
different settings as if they were equivalent.

## 10. CLI and developer experience

Keep the CLI useful and predictable.

Prioritize:

-   Clear run progress and current task.
-   Streaming model and tool output.
-   Approval prompts with readable diffs.
-   Background job inspection.
-   Cancellation and resume.
-   Run history and replay.
-   Final summary of files changed, checks run and checks skipped.
-   Clear provider/configuration diagnostics.

A richer UI can be built later on top of stable runtime APIs and events.
Do not couple core agent execution to a particular terminal UI or
frontend.

## 11. Suggested target architecture

This is a conceptual target, not a requirement to immediately rename or
split every existing file.

``` text
CLI / API
   |
Run Manager
   |
Orchestrator
   |-- Planner + Task Graph
   |-- Agent / Worker Registry
   |-- Context + Project Memory
   |-- Budget Manager
   |
Tool Scheduler
   |
Tool Registry + Execution Context
   |-- Filesystem Tools
   |-- Shell / Background Jobs
   |-- Git Tools
   |-- MCP Tools
   |
Policy + Approval
   |
Execution Backend / Sandbox
   |
Workspace / Git Worktrees
   |
Verification + Recovery
   |
Session Store + Checkpoints
   |
Typed Event Bus + JSONL
   |
Evaluation + Replay
```

Keep provider adapters, repository intelligence and observability behind
explicit interfaces. Preserve existing modules when they already satisfy
the required contract.

## 12. Prioritized delivery plan

### Phase 1 --- Core developer experience

After reliability/security foundations:

1.  Interactive diff preview and approval.
2.  Background shell jobs.
3.  Read-before-edit and stale-file detection.
4.  Multi-edit and `replace_all`.
5.  Git status/diff/rollback workflow.

### Phase 2 --- Repository intelligence

1.  Repository map.
2.  TypeScript/JavaScript symbol outline and navigation.
3.  Diagnostics integration.
4.  Dependency-aware test selection.
5.  Incremental indexing.

### Phase 3 --- Controlled orchestration

1.  Persistent task graph.
2.  Specialized role configurations.
3.  Bounded worker scheduling.
4.  Git worktree isolation for mutating workers.
5.  Independent review and verification.

### Phase 4 --- Provider and MCP ecosystem

1.  Provider registry and configuration.
2.  OpenAI-compatible adapter.
3.  Anthropic adapter.
4.  Capability-aware model routing.
5.  MCP OAuth and operational hardening.

### Phase 5 --- Measurement and advanced capabilities

1.  Cost and token budgets.
2.  Run history and replay.
3.  Project engineering memory.
4.  30--50 task benchmark.
5.  Multi-model and ablation evaluation.
6.  CI benchmark reporting.

## 13. Explicitly defer these features

Do not prioritize these until the core product is stable and
benchmarked:

-   Plugin marketplace.
-   Complex visual workflow builder.
-   Large collection of always-on specialized agents.
-   Distributed multi-machine execution.
-   Browser automation as a core dependency.
-   Full graphical IDE/frontend.
-   Implementing complete language servers from scratch.
-   Automatic commits/pushes without user authorization.

These may become useful later, but they do not solve the first-order
reliability and coding-quality problems.

## 14. Product-level definition of done

Coding-Harness should be able to:

-   Understand a new repository without requiring extensive manual
    setup.
-   Explain a proposed implementation plan.
-   Make bounded changes while preserving pre-existing user work.
-   Show and obtain approval for risky changes.
-   Run foreground and background commands safely.
-   Use tests and diagnostics to verify changes.
-   Recover from interruptions without pretending incomplete work
    succeeded.
-   Delegate independent tasks without shared-workspace corruption.
-   Work with multiple model providers through explicit capabilities.
-   Explain what it changed, what it verified and what remains
    uncertain.
-   Produce reproducible benchmark results showing improvement over
    previous versions.

## 15. Implementation instructions

-   Treat the reliability roadmap as a prerequisite for advanced
    features.
-   Inspect the actual code before implementation; this document is a
    target, not proof that a feature is absent.
-   Reuse working code and interfaces. Avoid unnecessary rewrites.
-   Implement one phase at a time.
-   For every feature, define behavior, failure modes, permissions,
    tests and acceptance criteria before coding.
-   Add regression tests and run the full suite after each phase.
-   Keep documentation synchronized with implemented behavior.
-   Mark a feature complete only when it works, is tested and is
    documented.
-   Prefer a smaller set of dependable capabilities over a large set of
    partially implemented features.
