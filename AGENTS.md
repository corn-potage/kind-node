# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository. Read
[PRODUCT.md](PRODUCT.md) for what KindNode is for and which product decisions
are still open.

## What this is

KindNode is an Electron desktop app that installs and runs Ethereum nodes on a
home computer. Node clients run as containers under Podman, which KindNode
installs and manages (on macOS and Windows inside a Podman VM). It is a fork of
[NiceNode](https://github.com/NiceNode/nice-node), currently at version 0.7.x.

## Setup and commands

- Node.js 24 (see `.nvmrc`; 22.23.4+ also works) and npm 11+.
- `npm install` installs dependencies. Husky hooks are installed by `prepare`.

| Task | Command |
| --- | --- |
| Run the app in development | `npm start` |
| Lint | `npm run lint` |
| Format and safe fixes | `npm run safeFix` |
| All unit tests | `npm run test` |
| Frontend tests only | `npm run testFrontend` |
| Backend tests only | `npm run testBackend` |
| Type check | `npm run typecheck` |
| Package for this platform | `npm run package` |
| Build installers | `npm run make` |
| Storybook | `npm run storybook` |
| e2e tests (need a packaged build) | `E2E_BUILD=true npm run make` then `npm run wdio` |
| Real Podman network check (opt-in, starts containers) | `KINDNODE_REAL_PODMAN_TEST=1 npm run testCi -- podmanNetwork` |
| Real Podman image retention check (opt-in, builds images) | `KINDNODE_REAL_PODMAN_TEST=1 npm run testCi -- podmanImageRetention` |

The pre-commit hook runs `safeFix`, `lint`, `package` and `test`, so commits
are slow. CI (`.github/workflows/test.yml`) runs `npm ci`, `lint`, `test` and
`typecheck` on Ubuntu. The type check has no errors; keep it that way
without `@ts-ignore` or similar suppressions.

A local `.env` can set `KINDNODE_ENV=development`.

## Layout

- `src/main/` – Electron main process (Node.js).
  - `main.ts` entry, `preload.ts` bridge, `ipc.ts` handlers,
    `messenger.ts` sends main-to-renderer messages, `appWindow.ts` holds the
    app window and menu.
  - `containers/` the container runtime interface (`runtime.ts`), run and
    init specs (`containerSpec.ts`), client start/stop (`nodeContainers.ts`),
    private networks (`networkPolicy.ts`), ports, ownership and metrics.
  - `podman/` Podman install, VM (`machine.ts`) and `podmanRuntime.ts`, the
    Podman implementation of the runtime interface.
  - `nodeManager.ts`, `nodePackageManager.ts`, `nodeLibraryManager.ts`
    lifecycle of nodes, node packages and the bundled spec library.
    `upgradeRecovery.ts` and `clientVersionManager.ts` verify client
    version changes and decide when a rollback is safe.
  - `health/` Ethereum health monitor and runtime state sent to the UI.
  - `history/` bounded resource and sync history in
    `userData/history/timeseries-v1.json`.
  - `state/` persisted app state (electron-store): nodes, packages, settings,
    notifications, the operation journal. `storeMigrations.ts` versions the
    saved state: add a migration there, with a test, when its shape
    changes.
  - `nn-auto-updater/`, `updater.ts` app auto-update (Linux has its own path).
  - `benchbuddy/` sync benchmarking helper.
- `src/renderer/` – React UI (Redux Toolkit state, vanilla-extract CSS).
  - `Presentational/` screens and flows (AddNode, NodeScreen, Preferences…).
  - `Generics/redesign/` reusable components, with Storybook stories.
  - `state/` Redux slices and services that call the main process over IPC.
- `src/common/` – types shared by both processes, plus `NodeSpecs/`.
  `ipc.ts` is the typed contract of every call and message between the UI
  and the main process. `nodeSelectors.ts` resolves a package's clients
  from their IDs. `dataCompatibility.ts` lists known client data format
  boundaries.
  - `NodeSpecs/<client>/<client>-vX.Y.Z.json` describe each client
    (image, ports, config controls, CLI flag translation). Node packages
    such as `ethereum` combine an execution and a consensus client. Specs are
    bundled with the app and imported in `src/main/nodeLibraryManager.ts`.
- `src/__tests__/` – vitest tests: `node/` backend, `react/` frontend, `ci/`
  slow install tests.
- `assets/locales/<lang>/*.json` – i18next strings. Add new English strings to
  `assets/locales/en/`; other languages are synced through Crowdin.
- `test/` – WebdriverIO e2e specs. `forge.config.cts` – Electron Forge
  packaging and makers.

## Conventions

- TypeScript, ES modules, 2-space indent, single quotes (Biome). Run
  `npm run safeFix` before committing.
- Keep main/renderer separation: the renderer reaches the system only through
  the preload bridge and IPC, and imports types from `src/common/`, not from
  `src/main/`. A new call needs an entry in `MainApi` and the channel list in
  `src/common/ipc.ts` and a handler in `src/main/ipc.ts`; the preload bridge
  picks it up from the list.
- UI text goes through i18n (`t('Key')`), not hard-coded strings.
- Keep the shipped UI and layouts. Propose UI changes separately rather than
  redesigning screens as part of other work.
- No analytics or telemetry of any kind (Sentry, Mixpanel and similar were
  removed on purpose). Don't add calls to third-party services the user didn't
  ask for.
- Don't link to nicenode.xyz or fetch from api.nicenode.xyz. Point links at
  this repository.
- Keep the NiceNode copyright line in `LICENSE`.
- Run processes with an executable and an argument array, never a shell
  string built from values. IPC handlers check the sender and validate every
  argument (`src/main/ipcValidation.ts`); specs come from the bundled library
  by ID. RPC ports are published on 127.0.0.1 only
  (`src/main/containers/networkPolicy.ts`).

## Commits and pull requests

- Titles: `type: description` or `type(scope): description`, description in
  lowercase. Types: feat, fix, docs, test, refactor, perf, style, build, ci,
  chore, revert.
- Fill in `.github/PULL_REQUEST_TEMPLATE.md` (Summary, Risk level, Scope, How
  to check it yourself).
- Don't put links to AI chat sessions in commit messages or PR descriptions.
- Keep PRs small and single-purpose.

## Things to be careful with

- Anything that touches node data folders, Podman VM settings, saved state
  migrations, client image changes or `nuclearUninstall.ts` can destroy a
  multi-day sync. Treat these as high risk and say so in the PR.
- Running a real node needs hundreds of GB of disk and hours of sync, so most
  changes can't be checked end to end in CI. Say what you did and didn't test.
- macOS and Windows packaged builds are currently untested.
