# Coding-Harness --- Production Reliability Roadmap

> **Purpose:** Make the existing Coding-Harness runtime safe,
> predictable, recoverable and testable before expanding its feature
> set.
>
> **Execution rule:** Audit the current implementation first. Preserve
> working capabilities. Implement one phase at a time, add regression
> tests, and run the complete test suite after every phase. Do not
> perform a giant rewrite.

## 1. Goals and non-goals

### Goals

-   Correct, bounded and cancellable agent execution.
-   Safe isolation between concurrent runs, agents and workspaces.
-   Secure filesystem and command execution.
-   Durable sessions, checkpoints and crash recovery.
-   Reliable provider/tool contracts and observable execution.
-   Reproducible tests and evaluations.

### Non-goals for this roadmap

-   Building a large frontend or plugin marketplace.
-   Replacing the existing agent loop, verification loop, recovery
    ladder, snapshots or MCP implementation without evidence that
    replacement is necessary.
-   Adding distributed execution before single-machine execution is
    dependable.
-   Adding many agents or tools before their execution semantics are
    safe.

## 2. P0 --- Correctness and immediate reliability fixes

### 2.1 Fix the current test failures

The current reported baseline is **120 passing and 4 failing across 14
files**:

-   Two `check_syntax` failures in `tools.test.ts`.
-   Two `SessionStore` `EPERM` failures in `v4.test.ts`, caused by
    writes to a hardcoded `~/.harness` path.

Required work:

-   Reproduce each failure and identify the underlying cause.
-   Fix `check_syntax` behavior and tests; do not weaken assertions to
    make tests pass.
-   Make the SessionStore root configurable through constructor options
    and/or a documented environment variable.
-   Use a unique temporary directory per test and clean it up.
-   Ensure tests never write to a developer's real home directory.
-   Add regression tests for both issues.
-   Run the full suite on supported operating systems.

**Acceptance:** all tests pass locally and in CI; tests do not depend on
a developer's home-directory permissions or pre-existing state.

### 2.2 Move context compaction into the agent loop

Current risk: if compaction only runs after the loop exits, a long task
can exceed the model context window before compaction is reached.

Required work:

-   Check context pressure inside the loop, before constructing the next
    model payload.
-   Make the threshold model-aware using the provider's context-window
    metadata and a configurable safety margin.
-   Prefer actual provider token usage when available; otherwise use a
    documented estimate.
-   Preserve the system prompt, current user request, unresolved
    tool-call/result pairs, important decisions, task requirements,
    changed-file summaries and recent relevant history.
-   Never split or discard an incomplete tool-call/result sequence.
-   Record compaction events and the reason/size of each compaction.
-   Test long runs with multiple tool calls and small context windows.

**Acceptance:** a task can continue across multiple compactions without
losing its requirements or producing malformed tool-call history.

### 2.3 Provider cancellation, timeouts and streaming

For Gemini and Ollama:

-   Accept an `AbortSignal` on every request.
-   Propagate cancellation from user interrupt, run cancellation,
    timeout and stall detection.
-   Support streaming responses and incremental tool-call assembly.
-   For Gemini, use the streaming endpoint where supported and send the
    API key through the `x-goog-api-key` header rather than a URL query
    parameter.
-   Add connection, first-token and overall request timeouts.
-   Handle partial streams, malformed chunks, disconnects and provider
    errors.
-   Ensure cancellation closes the underlying request/stream.
-   Test cancellation before response, during text streaming and during
    tool-call streaming.

**Acceptance:** Ctrl+C or run cancellation stops the active provider
request promptly; no abandoned stream continues consuming resources.

### 2.4 Sub-agent limits and policy inheritance

Sub-agents must not silently lose parent execution constraints.

Pass explicit configuration to child agents:

-   Workspace (`cwd`) and workspace identity.
-   Policy engine and permission profile.
-   Provider/client configuration.
-   Maximum iterations and recursion/delegation depth.
-   Token, time and cost budgets.
-   Abort signal or child cancellation signal.
-   Snapshot/checkpoint context.
-   Tool capabilities and allowed-tool list.
-   Event emitter and parent/run identifiers.

Additional rules:

-   Child budgets must be bounded by the remaining parent budget.
-   Child permissions may be narrower than the parent, never broader by
    default.
-   Enforce maximum delegation depth and concurrent-child count.
-   A parent cancellation must cancel its children.
-   Record child start, completion, failure and budget exhaustion.

**Acceptance:** a sub-agent cannot run indefinitely, escape its
workspace or bypass parent security policy.

### 2.5 File-change tracking and stale-read invalidation

The agent must detect modifications regardless of whether they came from
a dedicated file tool or a shell command.

Required work:

-   Track the initial workspace state using Git status/diff or the
    snapshot manager.
-   After shell commands and other potentially mutating operations,
    detect changed, added, deleted and renamed files.
-   Invalidate cached reads and stale file references.
-   Track file content hashes or version fingerprints, not only
    modification timestamps.
-   Preserve and distinguish user changes that existed before the run.
-   Attribute changes to tool calls where possible.

**Acceptance:** edits performed by `sed`, `mv`, `rm`, code generators or
scripts are reflected in changed-file tracking and verification.

### 2.6 Safe file reading

-   Detect binary content and avoid decoding it as ordinary text.
-   Enforce byte and character limits, not only line limits.
-   Handle minified or single-line files safely.
-   Support bounded reads by line range or byte range.
-   Return clear truncation metadata.
-   Avoid reading secrets or files outside the permitted workspace.
-   Test empty, binary, huge, minified, Unicode and unusually long-line
    files.

**Acceptance:** no single file read can unexpectedly consume an
unbounded amount of memory or model context.

### 2.7 Syntax checking

Replace assumptions that `bun build` is a universal syntax checker.

-   Detect language and file type.
-   For TypeScript, use the TypeScript compiler API or `tsc --noEmit`
    with project-aware configuration.
-   For JavaScript/TypeScript snippets, use Bun's transpiler where
    appropriate.
-   For other languages, use an available language-specific
    parser/linter only when installed and configured.
-   Distinguish syntax validation from type checking, linting and full
    project builds.
-   Return actionable diagnostics with file and line/column.
-   Make unavailable validators explicit rather than reporting false
    success.

**Acceptance:** tests cover supported extensions and missing-tool
behavior; syntax validation does not claim to validate languages it
cannot parse.

## 3. P1 --- Architecture and execution safety

### 3.1 Remove global mutable execution state

Remove workspace-sensitive globals such as active client, active
snapshot manager and globally selected tool context. Remove
`process.chdir()` from agent, task, eval and resume flows.

Introduce an explicit execution context:

``` ts
interface ToolExecutionContext {
  runId: string;
  agentId: string;
  parentAgentId?: string;
  cwd: string;
  client: ModelClient;
  snapshotManager: SnapshotManager;
  policyEngine: PolicyEngine;
  abortSignal: AbortSignal;
  readFiles: Map<string, FileReadState>;
  changedFiles: Set<string>;
  emitEvent: (event: HarnessEvent) => void;
}
```

Tool contract:

``` ts
interface Tool<TArgs, TResult> {
  name: string;
  run(args: TArgs, context: ToolExecutionContext): Promise<TResult>;
}
```

Requirements:

-   Dependencies are created per run or injected through scoped
    services.
-   Every filesystem and shell tool receives the explicit workspace
    context.
-   Sub-agents receive their own context and scoped capabilities.
-   No tool infers its workspace from process-global CWD.
-   Concurrent runs cannot overwrite each other's client, snapshot or
    workspace state.

**Acceptance:** an integration test runs at least two agents
concurrently in different temporary workspaces and proves there is no
cross-read, cross-write or context leakage.

### 3.2 Harden filesystem path policy

-   Normalize and resolve paths relative to the authorized workspace.
-   Resolve symlinks before allowing access; reject links that escape
    the workspace unless explicitly permitted.
-   Block traversal, absolute-path escapes, alternate path separators
    and platform-specific edge cases.
-   Apply the same policy to read, write, edit, glob, grep, copy, move,
    delete and shell-mediated filesystem operations.
-   Re-check paths immediately before sensitive operations to reduce
    time-of-check/time-of-use races.
-   Protect sensitive locations and files by default.
-   Add tests for symlink escapes, nested links, `..`, Windows drive
    paths, UNC paths and case sensitivity.

Path checks alone are not a complete security boundary; command
execution also needs OS-level isolation.

### 3.3 Sandbox command execution

Create a sandbox/execution-backend interface rather than hard-coding one
platform:

``` ts
interface ExecutionBackend {
  execute(input: ExecutionRequest): Promise<ExecutionResult>;
  start(input: ExecutionRequest): Promise<ExecutionJob>;
  terminate(jobId: string): Promise<void>;
}
```

Support an appropriate local backend and optional stronger isolation
backends, such as Docker or platform-specific sandboxing.

For untrusted or unattended runs:

-   Restrict filesystem access to the workspace and explicitly mounted
    paths.
-   Apply CPU, memory, disk, process-count and wall-clock limits where
    supported.
-   Make network access configurable and default-deny where appropriate.
-   Use an allowlisted environment; do not blindly inherit all process
    environment variables.
-   Redact secrets from logs and tool output.
-   Terminate process trees, not only the shell parent.
-   Bound stdout/stderr capture and support streaming.
-   Record the effective sandbox profile and limitations.

**Acceptance:** security tests demonstrate that a command cannot read
protected host files or write outside its permitted workspace under the
configured sandbox.

### 3.4 Explicit permission profiles and approvals

Define documented profiles such as:

-   `read-only`
-   `workspace-write`
-   `trusted`
-   `untrusted`

Rules:

-   DENY is terminal and cannot be overridden by `autoConfirm`.
-   `autoConfirm` may only approve explicitly eligible ASK actions.
-   Destructive operations, access outside the workspace, secret access
    and network actions require explicit policy decisions.
-   Headless mode must use a deliberate profile; it must not implicitly
    approve every ASK.
-   Record approval decisions, policy version, action and reason.
-   Allow per-tool and per-path restrictions.

### 3.5 Tool execution scheduler

Replace blind parallel execution with explicit tool metadata:

``` ts
interface ToolMetadata {
  effect: "read" | "write" | "external";
  concurrency: "parallel" | "serial";
  idempotent: boolean;
  timeoutMs?: number;
  requiresApproval?: boolean;
}
```

Requirements:

-   Parallelize independent read-only operations.
-   Serialize conflicting writes to the same resource.
-   Treat external side effects conservatively.
-   Respect task dependencies and cancellation.
-   Bound concurrent tool calls.
-   Retry only operations known to be safe or idempotent.
-   Preserve tool-call ordering where the model's request requires it.

### 3.6 Durable session and task lifecycle

-   Use explicit lifecycle states for runs, tasks, jobs and tool calls.
-   Persist checkpoints atomically.
-   Validate persisted data against versioned schemas.
-   Recover safely from truncated/corrupt event tails.
-   Use file locks or transactional storage for concurrent session
    writes.
-   Record tool-call intent before execution and result afterward.
-   Mark interrupted operations as unknown/incomplete rather than
    falsely successful.
-   Make resume behavior explicit for operations that may have external
    side effects.
-   Keep session migrations versioned and tested.

**Acceptance:** kill the process during a run, restart it and verify
that the run can be inspected and safely resumed without duplicating
unsafe side effects.

## 4. P1 --- Structured events and observability

Introduce a typed event bus and JSONL event sink. Replace scattered
console logging inside runtime components with structured events; CLI
presentation can subscribe and render human-readable output.

Example event types:

``` ts
type HarnessEvent =
  | { type: "run.started"; runId: string }
  | { type: "model.request"; runId: string; model: string }
  | { type: "tool.started"; runId: string; tool: string }
  | { type: "tool.completed"; runId: string; tool: string }
  | { type: "guardrail.blocked"; runId: string; reason: string }
  | { type: "verification.completed"; runId: string; passed: boolean }
  | { type: "context.compacted"; runId: string }
  | { type: "run.completed"; runId: string };
```

Every event should include applicable timestamps, run/agent/task IDs,
parent IDs, status and duration.

Track:

-   Model/provider and request latency.
-   First-token latency and streaming duration.
-   Input/output/cache token counts when available.
-   Tool duration, failures and retries.
-   Verification outcomes.
-   Compaction and recovery events.
-   Budget consumption.
-   Approval and guardrail decisions.

Store events locally by default. Keep observability optional and avoid
logging secrets, full credentials or sensitive file contents.

**Acceptance:** a run can be reconstructed from its event stream
sufficiently to explain what happened, which tools ran and why it
completed or failed.

## 5. P2 --- Evaluation and release quality

### 5.1 Eval runner correctness

-   Remove process-global CWD changes.
-   Do not mutate benchmark task definitions when adding hidden tests.
-   Record actual iteration counts and tool-call counts.
-   Do not silently swallow result-persistence failures.
-   Isolate each evaluation in a clean workspace.
-   Preserve task inputs and expected outcomes.
-   Record provider, model, configuration, commit and benchmark version.

### 5.2 Regression and integration testing

Test at minimum:

-   Concurrent agents in separate workspaces.
-   Cancellation during provider streaming and tool execution.
-   Context compaction during a long task.
-   Shell commands that modify files.
-   Symlink and path traversal attempts.
-   Large/binary file reads.
-   Process-tree termination.
-   Session corruption and crash recovery.
-   Sub-agent budget and permission inheritance.
-   User modifications made while an agent is running.
-   Provider disconnects, timeouts and malformed tool calls.
-   MCP server disconnect and credential refresh failures.

### 5.3 CI and release gates

A release should require:

-   Full unit and integration suite passing.
-   Type checking and linting passing.
-   Security regression tests passing.
-   No known critical/high severity dependency vulnerabilities without
    an explicit waiver.
-   Eval benchmark results recorded against a baseline.
-   Build/package smoke tests on supported operating systems.
-   Migration and resume compatibility tests.
-   Documentation for security profiles and sandbox limitations.

## 6. Delivery sequence

### Phase 1 --- Immediate reliability

1.  Fix the four failing tests.
2.  Move compaction into the loop.
3.  Add provider cancellation, timeouts and streaming.
4.  Fix sub-agent configuration and budgets.
5.  Correct file-change tracking and stale reads.
6.  Harden bounded file reads and syntax checking.
7.  Make SessionStore configurable.

### Phase 2 --- Safe architecture

1.  Introduce `ToolExecutionContext`.
2.  Remove global mutable state and `process.chdir()`.
3.  Harden path and symlink policy.
4.  Add sandbox execution.
5.  Fix permission profiles and headless approvals.
6.  Add scheduler semantics and process-tree cancellation.

### Phase 3 --- Durability and observability

1.  Atomic checkpoints and lifecycle states.
2.  Crash recovery and safe resume.
3.  Structured event bus and JSONL storage.
4.  Run tracing and budget metrics.
5.  Correct eval persistence and isolation.

### Phase 4 --- Release hardening

1.  Add the full regression matrix.
2.  Add CI release gates.
3.  Document threat model and sandbox guarantees.
4.  Run benchmark baselines.
5.  Validate supported OS/provider combinations.

## 7. Production acceptance checklist

-   [x] All existing tests pass; the four reported failures have
    regression coverage.
-   [x] Compaction occurs during long runs before context overflow.
-   [x] Provider requests and tools support cancellation and bounded
    timeouts.
-   [x] Sub-agents inherit workspace, policy, budgets and cancellation.
-   [x] Shell edits are reflected in changed-file tracking.
-   [x] Binary and oversized file reads are safely bounded.
-   [x] Multiple runs can execute concurrently without shared-state
    leakage.
-   [x] No workspace switching relies on `process.chdir()`.
-   [x] Symlink/path traversal escapes are blocked.
-   [x] Untrusted command execution uses an explicit sandbox profile.
-   [x] DENY cannot be bypassed by headless or auto-confirm settings.
-   [x] Process trees are terminated on cancellation.
-   [x] Sessions recover safely after a crash.
-   [x] Tool execution and verification are traceable through structured
    events.
-   [x] Eval results are reproducible and persistence errors are
    visible.
-   [x] CI validates tests, type checking, security regressions and
    packaging.

## 8. Implementation instructions for the coding agent

Before each phase:

1.  Inspect the current source, tests, interfaces and implementation
    status. Do not assume this document describes the current code
    perfectly.
2.  Identify the exact files and call sites affected.
3.  Write a short implementation plan and list compatibility risks.
4.  Implement the smallest coherent change.
5.  Add or update tests before moving on.
6.  Run targeted tests, then the full test suite.
7.  Report changed files, test results, known limitations and remaining
    work.
8.  Update this roadmap's status only when the work is actually
    implemented and verified.

Do not mark a feature complete because an interface or placeholder
exists. It is complete only when behavior, tests and documentation are
present.
