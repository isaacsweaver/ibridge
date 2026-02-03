# execution-plan.md — library-api (in-process Node/TS SDK)

## Summary
Deliver an in-process Node/TypeScript SDK that exposes the existing iBridge iMessage capabilities (lifecycle, events, send, users) via `ibridge/imessage`, with silent-by-default behavior and deterministic tests. Refactor the current CLI to become a thin wrapper over an extracted engine while preserving existing CLI behavior.

## Assumptions / Open questions
- Assumption: The current codebase already has working implementations for receive/polling (chat.db), send (Messages AppleScript), users/state, and CLI transports (stdout/file) inside CLI-adjacent modules.
- Assumption: The repo already has a build pipeline that can emit JS + `.d.ts` (we will wire `ibridge/imessage` into the existing build rather than introduce a new build system).
- Open question (only if blocked during packaging): Is the published package name already `ibridge`, and is `exports` managed in `package.json` today? If not, we’ll add minimal `exports` with backward compatibility.

## Non-goals
- No new user-facing features beyond existing CLI parity (no daemon/IPC, no new event types beyond what the CLI already emits).
- No behavioral changes to the CLI UX/flags/output semantics (only internal rewiring to use the engine).
- No implicit logging/side-effects in library mode beyond `stateDir`, and only after `start()`.

## Acceptance criteria
- Import works: `import { createIMessageBridge } from "ibridge/imessage"` resolves at runtime and in TypeScript, without spawning the CLI.
- `createIMessageBridge({ stateDir, transports? })` requires `stateDir`; construction validates inputs and performs **no disk writes** before `bridge.start()`.
- Library defaults to silent: no stdout/file output unless transports are explicitly provided.
- `bridge.start()` / `bridge.stop()` are idempotent; `stop()` releases resources and causes `events()` iteration to complete gracefully.
- `bridge.events()` is `AsyncIterable<IMessageEvent>` backed by a bounded queue with deterministic behavior under backpressure and shutdown.
- `bridge.send(...)` matches CLI send semantics; failures surface as actionable rejections and/or structured error events without crashing the host process.
- `bridge.users.add/remove/list/enable/disable` matches CLI behavior; persistence is scoped under `stateDir`.
- CLI is a thin wrapper over the extracted engine and preserves existing observable behavior (including CLI transports).
- Deterministic tests exist via DI (fake chatDb reader, senders, clock); core behaviors pass in CI without macOS automation.
- Integration verification: a sample script imports `ibridge/imessage`, starts/stops successfully with fakes, and iterates at least one emitted event.

---

## Plan

1) **Repo reconnaissance + design lock**
- `LA-001` [SERIAL] (repo-navigator) Map current modules: where CLI `serve/send/users` logic lives, where state is persisted, how events are currently shaped/emitted, and where stdout/file logging happens. Output: a short “extraction map” (source paths → target components: Engine/EventBus/StateStore/Sender/CLI wrapper).  
  [DEPENDS_ON: none]
- `LA-002` [SERIAL] (review-engineer) Confirm proposed public SDK surface matches PRD/FRD/ERD: `createIMessageBridge({ stateDir, transports?, now?, chatDb?, senders?, ... })`, `bridge.start/stop/events/send/users.*`, error taxonomy, and “no writes before start”.  
  [DEPENDS_ON: LA-001]  
  Checkpoint: API signatures and event/error naming frozen before refactor.

2) **EventBus (AsyncIterable) foundation**
- `LA-003` [SERIAL] (engineer) **TDD** implement `EventBus<T>` with bounded queue and graceful shutdown:
  - Write failing tests first: ordering, backpressure behavior when queue full, multiple consumers policy (explicitly define: single consumer allowed vs fan-out), cancellation, `stop()` completion, and no leaks.
  - Implement minimal code to pass; refactor for clarity.
  - Add tests for “producer continues but blocks” (or chosen policy) deterministically.  
  [DEPENDS_ON: LA-002]
- `LA-004` [SERIAL] (review-engineer) Review EventBus semantics vs FR-003/ADR-002: backpressure, cancellation, and shutdown guarantees are explicit and documented in types.  
  [DEPENDS_ON: LA-003]

3) **Engine extraction (core logic, no CLI side-effects)**
- `LA-005` [SERIAL] (repo-navigator) Identify boundaries for extraction: polling (chat.db), state store, senders, transports, and CLI argument mapping. Propose target folder layout and minimal interface contracts for DI (chatDb reader, clock, filesystem adapter if needed).  
  [DEPENDS_ON: LA-001]
- `LA-006` [SERIAL] (engineer) **TDD** extract “Engine” module from CLI paths into library-internal code:
  - Write failing tests using fakes: engine start triggers poll loop wiring; stop halts; runtime errors are contained and surfaced as events (ERR-004/005/006 style).
  - Implement extraction with zero behavior change (keep existing logic; move behind interfaces).
  - Ensure no stdout/file usage in the engine by default (no implicit transports).  
  [DEPENDS_ON: LA-004, LA-005]
- `LA-007` [SERIAL] (review-engineer) Review that engine has no CLI-only side effects and that error handling meets “fail fast at start, contain at runtime” requirements.  
  [DEPENDS_ON: LA-006]

4) **StateStore + “no writes before start” enforcement**
- `LA-008` [SERIAL] (engineer) **TDD** refactor StateStore initialization so that:
  - Construction validates `stateDir` syntactically/semantically (e.g., non-empty, absolute/relative policy per repo conventions), but performs **no writes** until `start()`.
  - On `start()`, state store creates/migrates under `stateDir` only.
  - Tests: “construct then exit” produces zero filesystem writes; “start then stop” writes only under `stateDir`.  
  [DEPENDS_ON: LA-006]
- `LA-009` [SERIAL] (review-engineer) Review stateDir scoping + migration safety (bounded changes; no surprises outside `stateDir`).  
  [DEPENDS_ON: LA-008]

5) **Public SDK facade: createIMessageBridge + bridge API**
- `LA-010` [SERIAL] (engineer) **TDD** implement `createIMessageBridge(...)` and `IMessageBridge` facade:
  - Write failing tests: required `stateDir`, default silent, `start/stop` idempotency, `events()` AsyncIterable completion on stop, `send()` delegates to sender and emits expected events, `users.*` delegates to state store with deterministic results.
  - Implement minimal facade over Engine + EventBus + StateStore + injected deps (clock/chatDb/senders/transports).
  - Ensure config is constructor-only (no runtime mutation).  
  [DEPENDS_ON: LA-009]
- `LA-011` [SERIAL] (review-engineer) API review gate: public types/events stable, names consistent with existing CLI semantics, and DI points are sufficient for deterministic tests without exposing internals.  
  [DEPENDS_ON: LA-010]  
  Checkpoint: “public API freeze” before rewiring CLI and packaging.

6) **Transports (optional) + silent-by-default**
- `LA-012` [SERIAL] (engineer) **TDD** implement `Transport` interface and transport fan-out:
  - Tests: no transports => no stdout/file; configured transports receive the same events as `events()`; transport failures do not crash engine and surface as structured error events.
  - Implement stdout/file/custom transport adapters as needed for CLI parity; keep library default `transports: []`.  
  [DEPENDS_ON: LA-011]
- `LA-013` [SERIAL] (review-engineer) Verify privacy posture: default library usage produces no output and no files outside `stateDir`.  
  [DEPENDS_ON: LA-012]

7) **CLI becomes thin wrapper (behavior preserved)**
- `LA-014` [SERIAL] (engineer) **TDD** refactor CLI commands (`serve/send/users`) to call the SDK/engine:
  - Add/adjust CLI-level tests (or harness) to assert current outputs/exit codes/event formatting remain unchanged.
  - Implement mapping: CLI flags/env → `createIMessageBridge` config; enable CLI transports explicitly (stdout/file) to preserve behavior.
  - Ensure CLI still performs any existing UX concerns (pretty printing, process exit handling) while engine stays library-safe.  
  [DEPENDS_ON: LA-013]
- `LA-015` [SERIAL] (review-engineer) Parity gate: diff-based or golden assertions show no CLI regressions for core commands.  
  [DEPENDS_ON: LA-014]

8) **Packaging: subpath export `ibridge/imessage` with types**
- `LA-016` [SERIAL] (engineer) Add the `ibridge/imessage` entrypoint and wire package exports/types:
  - Ensure built JS exists for the subpath and `.d.ts` resolves.
  - Add minimal packaging changes only (avoid restructuring build).  
  [DEPENDS_ON: LA-011]
- `LA-017` [SERIAL] (review-engineer) Packaging review gate: Node ESM/CJS compatibility matches repo conventions; subpath export doesn’t break existing imports.  
  [DEPENDS_ON: LA-016]

9) **Deterministic test suite + DI fakes**
- `LA-018` [PARALLEL] (engineer) **TDD** add fakes/stubs for: chatDb reader, Messages sender, Mail sender, clock; ensure all core tests run without macOS apps/permissions.  
  [DEPENDS_ON: LA-011]
- `LA-019` [PARALLEL] (qa-engineer) Define + implement a deterministic integration-style test that:
  - Constructs bridge with fakes, starts, injects a simulated inbound event from fake chatDb, iterates `events()` to observe it, calls `send()`, then stops cleanly.  
  [DEPENDS_ON: LA-011]
- `LA-020` [SERIAL] (review-engineer) Test coverage gate: verifies “no writes before start”, bounded EventBus behavior, silent-by-default, and containment of runtime failures.  
  [DEPENDS_ON: LA-018, LA-019]

10) **Integration verification artifact (sample script)**
- `LA-021` [SERIAL] (engineer) Add a minimal sample script (repo-local) that imports `ibridge/imessage` and runs a start/stop/events loop using fakes (no macOS dependencies).  
  [DEPENDS_ON: LA-017, LA-020]
- `LA-022` [SERIAL] (qa-engineer) Manual verification checklist for maintainers: how to run the sample, expected output (ideally none by default), and how to enable transports explicitly.  
  [DEPENDS_ON: LA-021]

11) **Release readiness**
- `LA-023` [SERIAL] (release-engineer) Confirm versioning + publish readiness steps (no publish performed here): changelog note, export map review, and smoke test plan for a consumer app.  
  [DEPENDS_ON: LA-022]

---

## Risks & mitigations
- CLI regressions due to refactor: mitigate with CLI parity tests/golden outputs (`LA-014`/`LA-015`) and minimal behavior-preserving extraction (`LA-006`).
- Silent-by-default violated (PII leakage): mitigate with explicit transport opt-in + tests asserting no stdout/file output without transports (`LA-012`/`LA-013`/`LA-020`).
- EventBus semantics wrong (deadlocks or unbounded memory): mitigate with bounded queue + explicit backpressure tests + shutdown/cancellation tests (`LA-003`/`LA-004`).
- “No writes before start” accidentally broken by state initialization: mitigate by moving migrations/opens to `start()` and testing filesystem writes (`LA-008`/`LA-020`).
- Packaging/export breakage (subpath export conflicts): mitigate with export/type resolution tests and reviewer gate (`LA-016`/`LA-017`).

---

## Verification (commands/tests to run)
- Unit + integration tests: `yarn test`
- Typecheck: `yarn typecheck` (or repo equivalent)
- Build (ensures subpath JS + `.d.ts` emitted): `yarn build`
- Packaging sanity (consumer-like resolution): `node -e "import('ibridge/imessage').then(m=>console.log(Object.keys(m)))"` (or CJS equivalent if repo is CJS)
- Sample script run: `node path/to/sample-script.js` (or `yarn ts-node ...` depending on repo tooling)
- CLI parity smoke (key commands): `yarn dev imessage serve`, `yarn dev imessage send --to ... --text ...`, `yarn dev imessage users list` (or after build: `yarn start -- imessage serve`)
