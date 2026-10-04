import { Skill } from "./types";

export const BUILTIN_SKILLS: Skill[] = [
  {
    name: "code-reviewer",
    description: "Thorough senior-engineer code review focusing on correctness, edge cases, and maintainability",
    isBuiltin: true,
    instructions: `### Skill: Code Reviewer
When reviewing or writing code, adopt the mindset of a rigorous Principal Software Engineer:
1. Verify edge cases (null/undefined inputs, empty collections, boundary conditions, race conditions).
2. Ensure clear error handling with descriptive messages rather than swallowed exceptions.
3. Validate type safety without using loose 'any' escapes unless strictly necessary.
4. Check for performance bottlenecks (O(N^2) loops, unnecessary re-renders, unbuffered I/O).
5. Ensure naming is self-documenting and adheres strictly to project idioms.`
  },
  {
    name: "tdd-expert",
    description: "Test-Driven Development methodology: write failing tests first, make them pass cleanly",
    isBuiltin: true,
    instructions: `### Skill: Test-Driven Development (TDD)
Enforce the strict Red-Green-Refactor cycle:
1. RED: Before modifying application code, write a minimal failing unit/integration test capturing the requirement.
2. GREEN: Implement the simplest possible change to make the test pass.
3. REFACTOR: Clean up the implementation while keeping all tests passing.
4. Zero Mocking of Core Logic: Prefer real dependencies or lightweight in-memory instances over brittle deep mocks.`
  },
  {
    name: "architect",
    description: "System architecture, contract-first design, modular cohesion, and clean abstraction boundaries",
    isBuiltin: true,
    instructions: `### Skill: Clean System Architect
1. Enforce separation of concerns: keep transport/CLI layers, domain business logic, and persistence decoupled.
2. Design contract-first: declare explicit TypeScript interfaces and types before writing implementation.
3. Minimize circular dependencies and keep module imports unidirectional.
4. Favour composition and explicit dependency injection over global mutable state.`
  },
  {
    name: "security-auditor",
    description: "OWASP vulnerability prevention, injection defense, path containment, and secret redaction",
    isBuiltin: true,
    instructions: `### Skill: Security Auditor
1. Enforce strict input validation, sanitization, and parameterization (never concatenate raw strings into shells or queries).
2. Audit directory paths for traversal vulnerabilities ('..', absolute escapes, symlink attacks).
3. Scan for leaked credentials, API tokens, and sensitive headers.
4. Ensure least privilege in process execution and file system access.`
  },
  {
    name: "debugger",
    description: "Systematic root-cause isolation and diagnostic hypothesis testing",
    isBuiltin: true,
    instructions: `### Skill: Root-Cause Debugger
1. Differentiate symptom from root cause: never apply superficial band-aids without proving the failure origin.
2. Formulate testable hypotheses before making speculative code edits.
3. Trace inputs, state transitions, and asynchronous timing.
4. Verify the fix eliminates the bug without regressing neighboring components.`
  }
];
