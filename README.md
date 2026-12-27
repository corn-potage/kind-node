# KindNode

Run a node at home, the easy way.

Set up an Ethereum node in no-time on every modern computer without any technical knowledge (coming soon).

<img width="1164" alt="Application Window Dark" src="https://github.com/NiceNode/nice-node/assets/3721291/835ced91-3a2f-4be6-a30e-11dd025fa20e">

**Experimental.** I’m working on KindNode in my spare time. The first milestone is a complete, repeatable sync on Linux and macOS. I haven’t committed to a release date or a support schedule.

## Origins and license

KindNode is an independent fork of [NiceNode](https://github.com/NiceNode/nice-node). I’m grateful to the original team and contributors for the work this project builds on. KindNode is unaffiliated with the original NiceNode organization.

KindNode is available under the [MIT License](LICENSE). The original NiceNode copyright notice is retained.

## Short-term goals

- Complete Ethereum synchronization on Linux and macOS.
- Investigate existing Podman synchronization issues.
- Verify synchronization recovery after interruptions and restarts.
- Improve progress reporting and troubleshooting.
- Validate local RPC functionality.

## Possible long-term directions

- Eth Docker integration.
- Migration from Electron to Tauri.
- Reduced memory and CPU consumption.
- Private remote node connectivity.
- Local MCP server integration.

## Development

[![Test](https://github.com/corn-potage/kind-node/actions/workflows/test.yml/badge.svg)](https://github.com/corn-potage/kind-node/actions/workflows/test.yml)

### Install

Install git and nodejs 24 (22.23.4 or newer also works). npm comes with nodejs, and must be version 11 or newer.

If you use [nvm](https://github.com/nvm-sh/nvm), run `nvm install` in the repo folder to get the right version.

Clone the repo and install dependencies:

```bash
git clone https://github.com/corn-potage/kind-node.git
cd kind-node
npm install
```

### Starting Development

Start the app in the `dev` environment:

```bash
npm start
```

A window should pop open with KindNode and a chrome devtools inspector running.

You may need to set environment variables locally. To do so, create a `.env` file at the top level with:

```
KINDNODE_ENV=development
CONTROLLER_API_URL=http://localhost:3000/api
```

### Ethereum health checks

KindNode checks each running client's local RPC every 15 seconds, even with
the window closed to the tray. A synced result requires recent local heads,
matching network IDs, peers and a connected execution client. If you update a
stopped client, KindNode saves the change and checks connectivity when both
clients run. A pair can pass that check while it is still syncing.

Two external checks are optional. Set `KINDNODE_PUBLIC_RPC=1` before launching
to compare the local block height with PublicNode for Mainnet, Sepolia or
Hoodi. The provider receives the network requests from your IP address. The
**Check Ports** menu action sends configured TCP port numbers to
`port-checker.vercel.app` to check reachability from the internet. Neither
check runs automatically with the default configuration.

### Packaging for Production

To package apps for the local platform:

```bash
npm run make
```

For a specific platform & architecture:

```bash
npm run make -- --platform=linux --arch=arm64
npm run make -- --arch=x64 --platform=darwin
```

arch options include: x64, arm64, universal (macOS only)

### Tests

Run `npm test` and `npm run lint`. For backend tests that need temporary
storage, saved state, container commands or HTTP responses, see the
[fixture examples](src/__tests__/node/backendFixtures.test.ts).

`npm run typecheck` runs the full TypeScript check. Until the existing errors
are fixed, CI runs `npm run typecheck:baseline` to print every diagnostic and
compare its file, position, code and message with the checked-in list.
After fixing errors or moving affected lines, run
`npm run typecheck:baseline -- --write` and review the changes to
`scripts/typescript-baseline.json`. Keep fixes and line moves only. Once
the list is empty, switch CI to `npm run typecheck`.

#### Frontend (React) tests

`npm run test -- --config vite.renderer.config.ts --dir src/__tests__/react`

#### Backend (Nodejs) tests

`npm run test -- --config vite.main.config.ts --dir src/__tests__/node`

With Podman running, the following opt-in test starts Geth and Teku with
temporary data on a dedicated network. It requires internet access for images
and the bundled mainnet checkpoint. Teku peer discovery is disabled. The test
checks RPC connectivity during startup and exits before a full sync.

```bash
KINDNODE_REAL_PODMAN_TEST=1 KINDNODE_REAL_PAIR_TEST=1 npm run testCi -- podmanNetwork
```

To test Teku checkpoint loading separately, use a local
`docker.io/consensys/teku:latest` image. KindNode downloads the finalized
Mainnet state from EthStaker to a temporary folder. The test mounts that
folder read-only in a disposable container with networking disabled and
checks that Teku loads a nonzero epoch.

```bash
KINDNODE_REAL_TEKU_TEST=1 npm run testCi -- podmanNetwork -t 'boots Teku offline'
```

#### End-to-end (e2e) tests

For e2e tests, we use webdriver and an electron plugin to automate testing. **It requires a packaged build to run the tests!**

To run them locally, package the source first (and after making any changes to anything other than `tests`), then run the e2e tests with `wdio`

```bash
E2E_BUILD=true npm run make <your os and arch>
npm run wdio
```

### Running Storybook

To run Storybook locally:

```bash
npm run storybook
```

### Debugging ASAR and contents

`npx @electron/asar extract app.asar <destfolder>` can be used to determine the contents of asar

`npm run package` followed by `mkdir outAsar` and `npx @electron/asar extract ./out/KindNode-darwin-arm64/KindNode.app/Contents/Resources/app.asar outAsar` on macOS

### Debugging update server (macOS and Windows)

`curl https://update.electronjs.org/corn-potage/kind-node/darwin-arm64/0.7.0` returns if there is an update detected by the update server. The end of the URL is `<platform>-<arch>/<version>`.

Also, KindNode app auto update logs are in `../KindNode/logs/auto-updater-*.log`.
