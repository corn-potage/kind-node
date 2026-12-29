# Implementation plan

This working plan turns the goals in [PRODUCT.md](PRODUCT.md) into engineering
milestones. Use [AGENTS.md](AGENTS.md) for repository conventions. Update the
checklist and verification notes as implementation progresses.

## Objective

Deliver a safe, reliable Ethereum node experience on Linux and macOS. A user
should be able to install a node, complete mainnet synchronization, use local
RPC and resume after a restart without opening a terminal. The application
should explain failures and protect existing node data.

The engineering review of main (`86b9898`) and the product documentation
inform this plan. Reproduce findings against the implementation branch before
changing code.

## Scope and constraints

- Retain Electron, React and TypeScript for v1. Preserve the existing UI and
  introduce only targeted improvements needed for reliability and diagnostics.
- Focus on Ethereum execution and consensus clients. Keep the hidden Layer 2
  and other application specifications compatible with existing installations.
- Preserve data and configuration from previous versions, including NiceNode.
  Back up persisted metadata before migrating it. Test migrations and rollback
  with fixtures. Keep destructive tests confined to isolated temporary data,
  dedicated containers and explicitly owned benchmark resources.
- Keep the application private by default. No analytics, telemetry or accounts.
  Explain optional external checks and give users control over them.
- Defer a runtime replacement, Rust/Tauri migration and remote wallet access
  until the relevant architecture decisions are supported by measurements.
- Windows remains outside the v1 qualification milestone. Avoid knowingly
  breaking its existing functionality.

## Milestones

| Phase | Work | Priority | Status |
| --- | --- | --- | --- |
| 0 | Development baseline and CI | Foundation | Verified locally |
| 1 | Storage safety | P0 | Implemented, runtime verification pending |
| 2 | Node and application lifecycle, crash recovery | P0 | Initial node lifecycle implemented, follow-ups and Podman verification pending |
| 3 | Security hardening and client version management | P0 | Hardening implemented, macOS verification and version management pending |
| 4 | Ethereum health monitoring and runtime state | P1 + P0 upgrade checks | Implemented, full sync and desktop verification pending |
| 5 | Architecture simplification and upgrade recovery | P1 + P0 upgrade recovery | Implemented, real client upgrade on desktop pending |
| 5A | Podman ownership and uninstall safety | P0 | Implemented, live checks pending |
| 5B | Graceful shutdown and Podman updates | P0 | Implemented, live checks pending |
| 5C | Configuration and storage safety | P0 | Implemented, live checks pending |
| 5D | Client upgrade reliability | P0 | Implemented, live checks pending |
| 5E | Desktop security and updater lifecycle | P0 | Implemented, live checks pending |
| 5F | Renderer correctness and resource use | P1 | Implemented, live checks pending |
| 6 | Runtime and storage evaluation | P1 | Pending |
| 7 | Release qualification | Release gate | Pending |

Phases 0–2 are the first implementation batches. Extract shared interfaces
during those fixes where doing so reduces duplication. Benchmark preparation
can proceed alongside the application work. P0 findings and the applicable
release tests must be resolved before another public build is distributed.

## Phase 0 — Development baseline and CI

- [x] Reproduce `npm test`, `npm run lint` and the TypeScript check.
- [x] Record the commit, environment and existing diagnostics.
- [x] Add CI type checking with a temporary baseline that prevents new
  diagnostics while the existing backlog is reduced.
- [x] Establish test fixtures for container commands, persisted state,
  temporary storage and mocked RPC/HTTP responses.
- [x] Review the product documentation, benchmark and Storybook branches.
  Integrate applicable changes separately and preserve user work.

At the review baseline, 35 backend tests and one frontend test passed,
Biome reported one warning and TypeScript reported 124 diagnostics. A full
Ethereum sync was not run.

**Exit criteria** — Reproducible checks and a safe test environment are in
place. CI reports regressions without concealing existing errors.

### Phase 0 verification

- Reproduced on `86b9898a12b21cc2f3ced182a11fe7f7808df3ce` with macOS
  27.3 arm64, Node 24.24.0, npm 11.21.3 and TypeScript 5.9.3. The original
  36 tests passed. Biome flagged an unused suppression at
  `ClientCard.tsx:224`. The full `tsc --noEmit` check exited 2 with 124 errors.
  The initial local install lacked `@types/semver`. Ubuntu CI installed the
  locked dependencies and reported 123 errors. Fixing six CLI fixture errors
  and the Vitest suite declaration reduced the baseline to 116. All remaining
  diagnostics are outside `src/__tests__`.
- Reviewed the Ethereum-first product guidance and Storybook PR #6. Both
  were integrated in the PR base at `a0056c0`, eight commits after the
  initial review. The updated source files produced the same diagnostics.
  The Mac benchmark at `28d672a` removes fixed-name resources during cleanup.
  Keep it separate until resource ownership is verified. No benchmark,
  Storybook browser run or mainnet sync was performed.
- In a temporary copy, replacing an existing error with a new one kept the
  count at 124 and correctly failed the original baseline check. The unit
  tests use mocked container and network responses and temporary on-disk state.

## Phase 1 — Storage safety

Relevant areas include `src/main/files.ts`, `dialog.ts`,
`nodeManager.ts`, `nodePackageManager.ts` and `util/jwtSecrets.ts`.

- [x] Correct directory existence checks and avoid blanket permission
  changes to existing directories, including Linux autostart.
- [ ] Create new managed directories with appropriate private defaults and
  verify container UID/GID compatibility. Secure JWT files and shared secrets.
  Private directory and JWT modes are covered by fixtures. Live Podman
  verification remains pending on Linux and macOS.
- [x] Allocate unique storage identifiers and create dedicated managed
  subdirectories within user-selected locations.
- [x] Record explicit storage ownership. Verify canonical paths and ownership
  before deleting data, with safeguards for roots, home directories, shared
  parents and symlink escapes.
- [x] Protect unmarked legacy storage until its ownership is established.
  Test upgrade and migration behavior without moving or deleting live data.
- [x] Require confirmed shutdown before storage deletion. Retain failed
  records and expose actionable retry errors. Show the exact deletion path.

**Exit criteria** — Tests cover roots, unrelated folders, symlinks, legacy
storage, permission handling, collisions and failed shutdown/removal. All
tests use isolated temporary data. No existing blockchain data is lost.

### Phase 1 verification

- New nodes and packages each receive a private directory under the selected
  storage location. A sibling ownership marker stays outside container bind
  mounts and remains available if deletion is interrupted. Removal validates
  the recorded paths and filesystem identities, checks for references from
  other nodes and Podman containers, and refuses mounted descendants.
- Existing installations keep their storage paths and modes. The upgrade
  performs no storage migration and creates no ownership markers for older
  nodes. Settings displays the recorded path and the removal dialog lets
  users keep unmarked data when removing a node. Bulk deletion stops before
  removing packages if any selected path is unmarked.
- Isolated tests cover custom and default storage, ownership and permission
  checks, symlink escapes, legacy state, collisions, interrupted removal,
  path confirmation and Podman shutdown failures. Mocked commands exercise
  removal without launching or modifying a Podman VM.
- Linux rootless namespace settings for the bundled Pathfinder and Minecraft
  specs have fixture coverage. The bundled Ethereum images retain their
  existing container user settings. Live UID/GID checks with the supported
  images on Linux and macOS remain pending, including the macOS VM bind
  mounts. Alternate image tags can use different IDs and are unverified.
  See [Podman user namespaces](https://docs.podman.io/en/stable/markdown/podman-run.1.html)
  and [Pathfinder image metadata](https://hub.docker.com/layers/eqlabs/pathfinder/latest/images/sha256-ee819bacafef753df81e6e347a1738945dd83b60b5c6dae2fd5eec37a196b789).

## Phase 2 — Node and application lifecycle, crash recovery

Relevant areas include `src/main/nodeManager.ts`, `nodePackageManager.ts`,
`podman/podman.ts`, `preload.ts` and state modules.

- [x] Persist and propagate start/stop errors through IPC and the renderer.
- [x] Derive package readiness from all required services; keep observed
  container state separate from synchronization health and user intent.
- [x] Make initialization retryable and record each stage only after success.
- [x] Sequence runtime readiness, container inspection, state reconciliation,
  restart eligibility and monitoring. Handle missing container IDs per node.
- [x] Serialize conflicting operations on the same node or package.
- [x] Make package creation transactional; roll back only resources created
  by that attempt.
- [x] Apply settings by ID with a single validated update. Keep the dialog
  open or surface an error when the save fails.
- [x] Return per-subscription unsubscribe functions from the preload bridge
  and clean up polling, timers and child processes.

```mermaid
flowchart TD
    A["Load stored state"] --> B["Wait for runtime readiness"]
    B --> C["Inspect and reconcile containers"]
    C --> D["Restart eligible packages"]
    C --> E["Preserve user-stopped state"]
    D --> F["Monitor and publish status"]
    E --> F
```

### Follow-up — Application lifecycle coordinator (P0)

- [ ] Route tray quit, app updates, system shutdown, process signals and
  suspend/resume through one main-process coordinator. Keep closing the
  window to the tray distinct from quitting. Define which clients and
  runtime resources should stop or resume for each event.
- [ ] Block conflicting starts, cancel background work, stop affected
  clients before their VM and flush pending state before exit or install.
  Bound shutdown time and record incomplete steps. Repeated quit requests
  share one operation. A quick wake waits for suspend work to finish
  before reconciling and restarting eligible clients.

### Follow-up — Crash-recoverable operations (P0)

- [ ] Persist a small operation journal for package creation, removal,
  client upgrades and future storage migrations. Record intent, affected
  IDs and resource paths before making changes. Checkpoint each verified
  stage and clear the entry only after verifying the final state.
- [ ] On launch, reconcile unfinished entries with stored records, files
  and containers before automatic restarts. Make retries safe to repeat.
  Resume or roll back only verified steps within the original authorization.
  If ownership, deletion scope or data compatibility is uncertain, preserve
  the data, pause the affected package and explain how to recover.

**Exit criteria** — Regression tests cover either client failing to start,
stop failures, interrupted initialization, incomplete package creation,
concurrent operations, restart recovery and stale settings. No package
reports running when a required service has failed. Exercise overlapping
quit requests, update shutdown, timeouts and rapid suspend/resume. Simulate
process loss between journal stages and during recovery. Repeated launches
must preserve user data and avoid duplicate resources or partial starts.

### Phase 2 verification

- The application lifecycle coordinator now handles tray quit, process
  signals, system shutdown, suspend/resume and the app installer handoff.
  Phase 5B gives full quit and update preparation a 270-second budget. Each container gets 120 seconds to stop. Full quit
  skips VM shutdown when client stops cannot be confirmed. App updates
  require confirmed client stops and leave the runtime available for the
  updated app. Suspend leaves the runtime in place and resume waits for
  pending stop work before restarting eligible clients.
- Mocked checks cover concurrent quit requests, timeouts, update failures,
  and wake while managed clients are still stopping. Verify actual quit,
  update and power events with Podman on supported platforms before marking
  the follow-up complete.
- The operation journal checkpoints package setup, node and package
  removal, and client spec updates before writing state or touching node
  storage. Startup checks unfinished entries before automatic restarts.
  It can roll back unpublished setup with verified ownership and no
  container mounts, or finish removing records after verified cleanup.
  Interrupted storage deletion requires fresh confirmation. Interrupted
  client updates stay paused until retried unless the new config was
  saved and no restart was required.
- Tests use temporary folders and mock Podman and state. Actual process
  interruption on Linux and macOS still needs runtime verification.
  Future storage migrations and image-version compatibility checks
  will use the journal when those operations are implemented.

- Built on the Phase 1 branch (`e08c659`, PR #8, still open). Checked on
  Ubuntu 24.04 x64 in a container, Node 22.24.0, npm 11: lint (one existing
  warning), 110 passing unit tests (one skipped), the type check baseline (114
  diagnostics, two fewer than before; the rest moved lines) and
  `npm run package`. The packaged app launched under Xvfb without Podman
  installed, reported Podman as not ready and restarted nothing.
- Regression tests use mocked Podman commands, in-memory state and
  temporary storage. They cover either client failing to start, stop
  failures, crashes, init command failure and retry, failed package
  creation, queued operations, launch reconciliation and restart, stale
  settings and listener cleanup.
- Not yet run against real Podman on Linux or macOS. No mainnet sync.
- Design notes: operations on a node or package wait in a per-ID queue; a
  package operation holds the package and its services. Package status is
  derived from its services' container state; sync health is still
  computed in the renderer (Phase 4), and user intent stays in
  `stoppedBy`. Failures are kept as `lastError` on the node or package
  and shown as notifications; showing them on the node screen is a UI
  change to propose separately. Stopping a client that never had a
  container still reports a stop failure.

## Phase 3 — Security hardening and client version management

Relevant areas include `src/main/ipc.ts`, `preload.ts`, `main.ts`,
`corsMiddleware.ts`, `podman/`, `downloadFile.ts`, `nn-auto-updater/`
and `src/common/nodeConfig.ts`.

- [x] Use executable and argument arrays for process execution. Validate
  arguments, remove unnecessary shell execution and separate display strings
  from actual commands. Test spaces, punctuation and platform-specific paths.
- [x] Validate IPC senders, frames and payloads at runtime. Resolve trusted
  bundled node specifications by ID and restrict updates to permitted fields.
  Remove unrestricted store access.
- [x] Harden renderer isolation, navigation, external URL handling and CSP.
  Replace broad localhost CORS overrides with scoped local RPC access.
- [x] Apply a centralized network exposure policy. Public peer-to-peer ports
  remain available. Bind application RPC and administrative APIs locally;
  connect the execution and consensus services through a private network
  with JWT authentication for the Engine API.
- [x] Verify installer and updater integrity using trusted signatures or
  authenticated checksums where supported. Validate expected signing
  identities, failed responses and cached files; use atomic downloads.
- [x] Redact sensitive environment values, credentials and private endpoint
  configuration from logs and diagnostic exports.

### Client version manager (P0, continues through Phases 4 and 5)

- [ ] Give one main-process manager responsibility for installing and
  updating client images. Record the installed version and verified image
  digest for each client. Identify existing installations from local image
  and container metadata. Flag ambiguous versions for repair.
- [ ] Start from the recorded local image. Check for updates independently
  of startup and resolve mutable tags only during explicit installation or
  upgrade. If the image is missing, offer to restore the recorded digest.

**Exit criteria** — Security regression tests cover invalid requests,
argument handling, installer integrity and safe defaults. Verify real
network bindings and execution/consensus connectivity on Linux and macOS.
Any unresolved security issue is documented with its release impact.
Verify that an installed client starts with the same digest when the
registry is offline or its default tag has moved.

### Phase 3 verification

- Built on the Phase 2 branch (`69c557c`, PR #9, still open). Checked on
  Ubuntu 24.04 x64 in a container, Node 22.24.0, npm 11: lint (one existing
  warning), 198 passing backend tests (one skipped) and 4 frontend tests,
  the type check baseline (114 diagnostics; one existing error changed only
  in the order of a union type) and `npm run package`.
- Real Podman 4.9.3 (rootful) on the same Linux machine: the opt-in test
  `KINDNODE_REAL_PODMAN_TEST=1 npm run testCi -- podmanNetwork` ran Geth with
  the generated arguments from a storage path containing spaces, quotes and
  `$`. HTTP RPC answered on 127.0.0.1 and not on the LAN address, peer ports
  were published on 0.0.0.0, the Engine API was not published, and on the
  private network it answered with the JWT (200) and refused a missing or
  wrong one (401).
- The packaged app ran under Xvfb. The page loaded under the new CSP and
  sandbox, IPC worked from the app page, an invalid node ID was refused, an
  inline script and navigation to a web page were blocked, and a child
  frame had no bridge. Adding an Ethereum node (Nethermind and Lodestar)
  through the UI created the package network and both containers with the
  expected ports; Nethermind answered Engine API calls on the private
  network with the package's JWT. Lodestar exited because this sandbox
  blocks its checkpoint sync host. Removing the package removed both
  containers and the network. No mainnet sync.
- The macOS Podman installer from the pinned release (5.4.0) matches the
  published `shasums` and is signed by "Developer ID Installer: Red Hat,
  Inc. (HYSCB8KRL2)", read from the package itself. `pkgutil` was not run.
- Not verified: macOS (127.0.0.1 port publishing through the Podman VM,
  the private network, the installer signature check), rootless Podman on
  Linux, Windows, Squirrel updates on macOS (they rely on the app's code
  signature; packaged macOS builds are untested).
- Release impact: hidden Layer 2 and Starknet specs that reach a local
  Ethereum node through `host.containers.internal:8545` lose that
  connection on Linux, because the Ethereum RPC now listens on 127.0.0.1.
  They are hidden in v1. The renderer still contacts publicnode.com and
  google.com (allowed by the CSP until Phase 4 makes them optional).

## Phase 4 — Ethereum sync and health monitoring

Relevant areas include `src/renderer/state/rpcExecuteTranslation.ts`,
`src/renderer/Presentational/NodePackageScreen/`,
`src/renderer/Presentational/SidebarNodeItemWrapper/`,
`src/main/tray.ts`, `src/main/ports.ts` and `httpReq.ts`.

- [x] Run one Ethereum health monitor in the Electron main process. Use
  Phase 2's lifecycle state to track which service clients are running.
  Poll each running client once per cycle regardless of how many views are
  open, and keep monitoring when the window closes to the tray. Cancel or
  discard in-flight results when a client stops, restarts or changes RPC
  configuration. Clean up polling on app exit.
- [x] Move health RPC requests into the main process and reuse the existing
  client RPC translations. Centralize timeouts, cancellation, status checks,
  bounded retries and response validation.
- [x] Derive one health snapshot per Ethereum package from its execution and
  consensus client readings. Include per-client availability, peer counts,
  progress, observation timestamps and detected issues. Use fresh block
  heights and slots, chain identity, sync distance, optimistic sync and
  execution-layer connectivity when evaluating package health. Keep sync
  health separate from container lifecycle state and the user's stop intent.
- [x] Distinguish connecting, syncing, synced, stalled, degraded and unknown.
  Require fresh evidence for a synced result. Two matching but stale heads
  are insufficient, and missing RPC data must never imply success.
- [x] Keep the latest snapshot in main-process memory. Give the sidebar,
  node screen and client cards an initial snapshot and subsequent updates
  over typed preload IPC, keyed by package and service IDs. Have the tray
  read the same state directly. Remove the replaced renderer polling and
  health calculations so each consumer only decides how to present the data.
- [x] Detect prolonged stalls, low peers, insufficient disk and memory,
  including container OOM exits. Surface clear recovery advice.
- [x] Centralize port allocation and protocol handling; verify actual OS
  availability and recover from allocation conflicts.
- [x] Make external port checks and public RPC reference comparisons optional.
  Respect the selected Ethereum network. Remove unnecessary Google probes.
- [x] **Client upgrade checks (P0).** Have the version manager validate
  the proposed execution and consensus pair for the selected network before
  changing either client. After an upgrade, use fresh health observations
  to verify both clients respond, agree on the network and communicate with
  each other. Allow a healthy client to continue syncing.
- [x] **Runtime state (P1).** Keep observed container state, current resource
  usage, peers and sync progress in main-process memory. Rebuild observations
  on launch. Send changed readings by ID over IPC so routine polls avoid
  rewriting or broadcasting the entire node collection.

```mermaid
flowchart TD
    A["Phase 2 lifecycle state"] --> D["Health monitor in Electron main"]
    B["Execution client RPC"] --> D
    C["Consensus client RPC"] --> D
    D --> E["In-memory package and client health"]
    E --> F["System tray"]
    E --> G["Typed preload IPC"]
    G --> H["Renderer state"]
    H --> I["Sidebar"]
    H --> J["Node screen and client cards"]
```

**Exit criteria** — The sidebar, node screen and tray agree for the same
package. Opening additional views does not add RPC polling. Closing and
reopening the window while the tray is active preserves monitoring and
shows the latest snapshot. Tests cover late results after a stop or restart,
stale but matching heads, invalid or missing RPC data, offline clients,
network mismatch, progress, stalls and recovery. Public RPC failure does
not produce a false sync result. Tests reject incompatible client pairs
before installation and distinguish post-upgrade connectivity failures
from normal sync progress. A metrics poll leaves persisted configuration
untouched.

### Phase 4 implementation and verification

- The main process samples running clients every 15 seconds and cancels
  obsolete requests. A synced package needs readings at most 30 seconds old,
  heads at most 90 seconds old and no more than two blocks apart. Tests
  simulate a closed window, subscription replacement, late results and
  network failures. Check tray and window behavior in a packaged app during
  release qualification.
- The node screen gives recovery advice after 20 minutes without progress
  on a stale head, five minutes below five peers, less than 40 GB free,
  95% combined container memory use or an out-of-memory exit. Observations
  and up to 24 hours of resource samples stay in memory. Lifecycle changes
  and pending update verification survive restarts.
- Local TCP and UDP probes cover the configured protocols. Podman retries
  a bind conflict once. External port checks require the menu action and
  public height comparisons require `KINDNODE_PUBLIC_RPC=1`.
- Pair validation uses the bundled service options, network translations,
  image tag syntax and private Engine API endpoint. A running pair has
  60 seconds to demonstrate fresh connectivity after an update. Failed
  verification keeps the update journal for retry. A stopped pair waits
  for its next start. The existing update modal distinguishes these cases.
- The real macOS Podman test found that Teku needed its REST interface
  enabled inside the container. The host mapping remains on loopback.
  Geth and Teku passed the connectivity check during startup using the
  bundled checkpoint. Full synchronization and other pairs remain untested.
- The bundled specifications cannot establish compatibility of every
  arbitrary image tag. Defer the release picker until a trusted version
  catalog and database compatibility rules are available. Image pinning
  and rollback remain in Phases 3 and 5.

## Phase 5 — Architecture simplification

Move reusable application logic into testable modules while retaining the
current renderer design.

- [x] Define a minimal container runtime interface and migrate existing
  Podman operations behind it.
- [x] Consolidate port, volume, environment, initialization and normal
  startup builders.
- [x] Normalize package records around service/node IDs and resolve current
  state through shared selectors. Test migration and rollback.
- [x] **State storage (P1).** Keep durable configuration, storage ownership,
  installed versions, user intent and recovery records in `electron-store`.
  Move historical resource and sync samples into bounded time-series
  storage with explicit retention and batched writes. Migrate legacy records
  with backup and rollback tests. Treat old observations as historical data.
- [x] **Client upgrade recovery (P0).** Use the Phase 2 journal to stage
  upgrades and retain the previous image identity. Check database format
  compatibility before upgrading or downgrading. If Phase 4 checks fail,
  restore the previous version only when it can safely open the current
  data. Otherwise preserve the data and provide a repair path.
- [x] Build on the lifecycle and health boundaries from Phases 2 and 4.
  Consolidate remaining renderer-to-main calls behind typed IPC and shared
  application modules.
- [x] Strengthen domain types, reduce circular dependencies and eliminate
  the TypeScript diagnostics without blanket suppressions.
- [x] Inventory usage of legacy Docker, PM2, hidden-client-specific code,
  obsolete logging and the vendored ethers library. Remove or isolate
  obsolete code after checking dependencies, licenses and compatibility.

```mermaid
flowchart TD
    A["React UI"] --> B["Validated IPC"]
    B --> C["Lifecycle manager"]
    B --> D["Ethereum health monitor"]
    B --> E["Configuration service"]
    C --> F["Container runtime"]
    C --> H["Persistent state"]
    D --> G["Local RPC clients"]
    E --> H
    F --> I["Podman or Docker"]
    B --> J["Client version manager"]
    J --> C
    J --> H
    D --> K["In-memory observations"]
    K --> L["Bounded metrics history"]
```

**Exit criteria** — One source of truth for current state, shared container
construction and health logic, a passing TypeScript check and no regression
of the supported UI workflows. Verify bounded history growth and migration
from older records. Test interrupted upgrades, safe rollback and refusal
to downgrade after an incompatible database change.

### Phase 5 implementation and verification

- **Removed code.** Docker support, the PM2 manager, unused GitHub and
  utility helpers, the vendored ethers build, the JSON-RPC translation layer
  and unused renderer components were unreferenced. `docker-cli-js`,
  `iconv-lite`, `electron-log` and `update-electron-app` were removed. Hidden
  node packages stay hidden, not deleted.
- **Container runtime.** `src/main/containers/runtime.ts` defines the
  operations KindNode needs (prepare, pull, inspect, tag, run, stop, remove,
  networks, events, stats). `podmanRuntime` implements them with argument
  arrays. Run and initialization specs come from one builder
  (`containerSpec.ts`), with client quirks in `clientQuirks.ts`.
- **Records by ID.** A package service stores only `{ id }` of its client.
  `src/common/nodeSelectors.ts` resolves services for the main process and
  the UI. `storeMigrations.ts` versions the saved state: it migrates in
  memory, validates, writes a private backup next to `config.json`, saves,
  verifies and restores the original on any failure, keeping three backups.
  A client copy whose own record was missing becomes retained storage, so
  storage deletion still avoids its folder.
- **History.** Resource samples (24 hours at most one a minute) and sync
  samples (7 days, one per 5 minutes) live in
  `userData/history/timeseries-v1.json`, written at most once a minute and
  on quit. Old `usage` arrays move there once. Samples from before a restart
  are marked historical and never shown as current. Sync milestones from the
  renderer's local storage move to the main process.
- **Upgrade recovery.** Each client records the image it runs and the
  newest version that opened its data. Before a version change KindNode
  checks known data format boundaries (Erigon 2 and 3), keeps the previous
  image under `localhost/kindnode-previous/<id>:previous` and saves the
  change before the container starts. A floating tag that moves is
  tracked the same way, and a moved tag that cannot open the data keeps
  the previous image. When the new version fails to start, exits during its
  checks or fails the pair check, KindNode goes back only if the new
  version never ran, reports the same version or uses the same image.
  Otherwise it stops the client, keeps the data and leaves a repair path.
  A running pair has 3 minutes to pass. After that the check continues in
  the background, with one notice after 30 minutes, instead of rolling back
  a slow database migration.
- **IPC.** `src/common/ipc.ts` defines every call and message with its
  types. Handlers must return the contract's types, the preload bridge is
  built from the channel list and `window.electron` is typed from it. The
  contract found three bugs: listeners received messages wrapped in an
  array, the Podman permission message used a different name than the
  installer expected, and a Podman update never reported completion.
- **Types.** `npm run typecheck` passes with no suppressions, and CI runs it
  instead of the baseline. madge finds 14 cycles, from 47 before this
  phase. Counting only imports that run, 3 remain, in the Podman CLI and VM
  code.
- **Verification.** 381 backend tests (one skipped) and 19 frontend tests.
  An opt-in real Podman test checks that the previous image survives a
  moved tag. The existing real network test passed. A packaged Linux build
  with Podman 4.9 migrated a saved state written in the old format (backup
  created, history imported), showed the package with its clients, started
  Geth (version read from its image), and stopped it on quit.
- **Found, not fixed here.** The bundled Lighthouse spec uses the
  `latest-modern` tag, which still points at Lighthouse v5.2.1 from June
  2024. That image rejects `--network hoodi` and cannot follow current
  forks. A real client upgrade, a rollback with a large database and the
  macOS VM remain untested.

## Phase 5A — Podman ownership and uninstall safety

Remove global uninstall commands from the menu. Keep shared installations, machines, keys and unrelated workloads intact. Include standalone nodes in confirmed removal plans and compare canonical mount paths.

## Phase 5B — Graceful shutdown and Podman updates

Stop verified container IDs with an explicit grace period. Coordinate quit deadlines, block competing starts and preserve machines during updates.

## Phase 5C — Configuration and storage safety

Serialize resets with node operations. Preserve network, storage and client identity, reject locked states and surface failures in the modal.

## Phase 5D — Client upgrade reliability

Reuse recorded images on ordinary starts. Retain rollback images, defer interrupted checks and test version comparisons and configuration migration.

## Phase 5E — Desktop security and updater lifecycle

Isolate tray IPC, validate senders and IDs, coordinate tray stops and bind native update events once across window recreation.

## Phase 5F — Renderer correctness and resource use

Stabilize hooks, modal and loading state, preserve multi-select edits and bound logs, notifications and background resources.

For Nethermind, compare recent Snap State Ranges progress alongside local RPC heights. Repeated messages or changes to the network target alone do not demonstrate local progress. Sample only the last 80 log lines every two minutes during sync. Keep the numeric observation in memory and fall back to RPC when unavailable. Verify the client log format with real nodes before release.

### Verification for Phases 5A–5F

Use fixture stores, temporary paths and mocked runtimes in unit tests. Before release, verify with disposable Linux and macOS nodes alongside an unrelated container. Exercise restart, suspend, update failure, tray reopen and removal. Confirm the unrelated workload survives and the original chain and data remain usable after restart. Never use an active sync as the test fixture.

Local verification on macOS passed lint, type checking and 467 unit tests (440 backend and 27 frontend). These used mocked clients and temporary storage, including a Snap progress fixture. They do not establish real database flush times, installer behavior, or successful full sync. The restart path uses the locally recorded image ID. If it is missing, an explicit client update can resolve the configured tag. An explicit check also compares supported floating tags with their Linux registry image for this architecture. The update pulls the selected manifest by digest and verifies its image ID before stopping the client. Registry restoration by recorded manifest digest remains open in Phase 3.

Follow-up tests cover post-initialization settings, recovery after failed Podman maintenance, anonymous registry checks using fixture responses, interrupted verification, CLI deadlines and a simulated tray preload. Confirm the actual tray in a packaged app, VM restarts, registry access and database compatibility on disposable systems before release.

## Phase 6 — Runtime and storage evaluation

Build on `claude/mac-storage-bench-1798166869`. Keep the benchmark independent
of production storage.

- [ ] Add run-specific IDs and ownership checks for cleanup, interruption
  handling, verified downloads and reproducible environment reporting.
- [ ] Benchmark native macOS, Podman shared storage, newer Podman with
  VM-native storage, and Docker shared/VM-native storage.
- [ ] Measure disk latency and throughput, sustained sync progression, CPU,
  memory, peers, actual VM resource allocation and incomplete-sync recovery.
  Use the same chain/client versions and comparable settings across runs.
- [ ] Follow up with full sync and restart tests on promising configurations.
- [ ] Evaluate Eth Docker integration against maintenance burden, supported
  clients, networking, data portability, storage control and user experience.
- [ ] Document the evidence, limitations and recommended runtime. If a runtime
  or storage migration is justified, plan a separate, recoverable migration
  with compatibility and data-preservation tests.

**Exit criteria** — Comparable results inform a documented decision. No
production runtime switch or Rust/Tauri rewrite occurs solely on speculation.

## Phase 7 — Release qualification

| Check | Linux | macOS |
| --- | --- | --- |
| Clean installation and initial setup | Pending | Pending |
| Execution and consensus startup | Pending | Pending |
| Complete Ethereum mainnet sync | Pending | Pending |
| Resume after app and host restart | Pending | Pending |
| Recover after unexpected shutdown | Pending | Pending |
| Insufficient memory/disk and peer diagnostics | Pending | Pending |
| Secure local RPC and private Engine API | Pending | Pending |
| Existing data/configuration compatibility | Pending | Pending |
| App update and rollback/repair path | Pending | Pending |
| Offline client restart, paired upgrade and recovery | Pending | Pending |

- [ ] Run lint, type checking, unit and integration tests on each PR.
- [ ] Run real container startup, shutdown, RPC and recovery checks on a
  recurring basis where supported.
- [ ] Record full sync results on representative Linux and macOS hardware,
  including the runtime, client versions, storage and resource configuration.
- [ ] Confirm privacy defaults, data safety and P0 security fixes before release.
- [ ] Document remaining supported-platform limitations.

**Exit criteria** — The v1 success criteria in PRODUCT.md are demonstrated
with recorded results. A mocked or time-boxed sync test does not count as
full mainnet synchronization.

## Implementation workflow and progress tracking

Work in small, independently reviewable batches.

1. Review the current source and reproduce the issue where possible.
2. Implement the fix with the smallest coherent scope.
3. Add regression tests and run the relevant checks.
4. Review security, migration and compatibility implications.
5. Record verification results, remaining risks and the next task.

Mark checklist items complete only when the corresponding change and
verification are complete. Use "Blocked" with a reason when a dependency is
unavailable. Distinguish mocked tests, integration tests, benchmarks and
real hardware qualification in progress notes.

| Reviewed change or milestone | Verification | Remaining work |
| --- | --- | --- |
| Initial engineering review, main `86b9898` | 36 unit tests passed, one lint warning, 124 TypeScript diagnostics | Reproduce baseline, then begin phase 1 |
| Phase 0 development baseline | 40 unit tests passed, one existing lint warning, 116 TypeScript diagnostics with locked dependencies | Verify corrected baseline in Ubuntu CI and begin Phase 1 directory safety |
| Phase 1 storage safety | Temporary filesystem tests and mocked Podman commands | Verify Linux and macOS container UID/GID access with isolated runtime resources |
| Phase 2 node lifecycle | 110 unit tests with mocked Podman and in-memory state, packaged Linux build launched without Podman | Start, crash, stop and relaunch an Ethereum node against real Podman on Linux and macOS |
| Phase 3 security hardening | 198 backend and 4 frontend tests, real Podman network test on Linux, packaged app run under Xvfb | Verify on macOS, then Phase 4 |
| Phase 4 Ethereum health | Unit tests with mocked RPC and lifecycle, local socket probes and six real Podman network checks on macOS arm64 | Verify a full sync, a client upgrade and tray behavior in a packaged app |
| Phase 5 architecture and upgrade recovery | 381 backend and 19 frontend tests, real Podman image retention and network tests, packaged Linux app migrating old records and starting Geth | Update the Lighthouse tag, then verify a real client upgrade and rollback on Linux and macOS |
