# Experimental continuation of NiceNode

This is an independently maintained fork of NiceNode, exploring improvements to node reliability, accessibility, privacy and resource efficiency.

Development is currently experimental and being undertaken in my spare time. There are no guarantees regarding releases, support or long-term maintenance.

This project is unaffiliated with the original NiceNode organization.

Run a node at home, the easy way.

Set up an Ethereum node in no-time on every modern computer without any technical knowledge (coming soon).

<img width="1164" alt="Application Window Dark" src="https://github.com/NiceNode/nice-node/assets/3721291/835ced91-3a2f-4be6-a30e-11dd025fa20e">

# Development

[![Test](https://github.com/corn-potage/kind-node/actions/workflows/test.yml/badge.svg)](https://github.com/corn-potage/kind-node/actions/workflows/test.yml)

## Install

Install git and nodejs 24 (22.23.4 or newer also works). npm comes with nodejs, and must be version 11 or newer.

If you use [nvm](https://github.com/nvm-sh/nvm), run `nvm install` in the repo folder to get the right version.

Clone the repo and install dependencies:

```bash
git clone https://github.com/corn-potage/kind-node.git
cd kind-node
npm install
```

## Starting Development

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

## Packaging for Production

To package apps for the local platform:

```bash
npm run make
```

For a specific platform & architecture:

```bash
npm run make -- --platform=linux --arch=arm64
npm run make -- --arch=x64 --platform=darwin
```
arch options include: ia32, x64, armv7l, arm64, mips64el, universal

## Tests

Unit tests with `npm run test`

### Frontend (React) tests
`npm run test -- --config vite.renderer.config.ts --dir src/__tests__/react`

### Backend (Nodejs) tests
`npm run test -- --config vite.main.config.ts --dir src/__tests__/node`

### End-to-end (e2e) tests

For e2e tests, we use webdriver and an electron plugin to automate testing.
**It requires a packaged build to run the tests!**

To run them locally, package the source first (and after making any changes to anything other than `tests`), then run the e2e tests with `wdio`

```bash
E2E_BUILD=true npm run make <your os and arch>
npm run wdio
```

## Running Storybook

To run Storybook locally:

```bash
npm run storybook
```


## Debugging ASAR and contents
`npx @electron/asar extract app.asar <destfolder>` can be used to determine the contents of asar

`npm run package` followed by `mkdir outAsar` and `npx @electron/asar extract ./out/KindNode-darwin-arm64/KindNode.app/Contents/Resources/app.asar outAsar` on macOS

## Debugging update server (macOS and Windows)
`curl https://update.electronjs.org/corn-potage/kind-node/darwin-arm64/0.7.0` returns if there is an update detected by the update server. The end of the URL is <platform>-<arch>/<version>.

Also, KindNode app auto update logs are in ../KindNode/logs/autoUpdater*.log.

