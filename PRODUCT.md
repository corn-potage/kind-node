# PRODUCT.md

What KindNode is for, who it serves, and which product decisions are still
open. This is a working draft: items marked **Open** are not decided, and the
"Suggestion" under each is only a starting point.

## One-line pitch

Run an Ethereum node at home, the easy way.

## The problem

Running your own Ethereum node is still a job for people comfortable with a
terminal, Docker and client release notes. A node that keeps you private and
independent of hosted RPC providers should be something any interested person
can set up on the computer they already own.

KindNode's predecessor, NiceNode, showed that people want this: a small group
of mostly hobbyist users ran it, and it was listed on ethereum.org for a while.
It stalled mainly because nodes often didn't finish syncing, especially on
macOS, and active development stopped.

## Principles

1. **A node that syncs, every time.** A complete, repeatable sync matters more
   than any feature. Nothing else ships until this is true on Linux and macOS.
2. **No technical knowledge needed.** Sensible defaults; the user picks a
   network and clicks start. Advanced settings stay available but out of the
   way.
3. **Private by default.** No analytics, no telemetry, no accounts. The app
   only talks to the network services it needs (container images, client
   releases, the Ethereum network itself, update checks).
4. **Honest status.** Clear progress, clear errors, and plain advice when
   something is wrong (low peers, low disk, not enough memory).
5. **Open source.** MIT licensed, built openly on GitHub.
6. **Keep what works.** The shipped NiceNode UI is the baseline. Improvements
   are proposed one at a time, not as a redesign.

## Current focus (first milestone)

From the README:

- Complete Ethereum synchronization on Linux and macOS.
- Find and fix the causes of slow or stalled sync under Podman.
- Recover cleanly after interruptions and restarts.
- Better progress reporting and troubleshooting.
- Working local RPC.

Early findings that shape this milestone:

- How node data is stored matters. NiceNode on macOS bind-mounts the data
  folder from the host into the Podman VM, which is a suspected (not yet
  confirmed) cause of slow sync. Storage inside the VM performed close to
  native disk in first tests.
- An execution plus consensus client pair needs a VM with roughly 12 GB of
  memory or more; with less, a client can be killed silently.
- Peer count and network quality can be the bottleneck, not the container
  engine, so the app should surface them.

## Success for v1

- A new user on a supported OS gets a fully synced Ethereum mainnet node
  without opening a terminal.
- After a restart or crash, the node resumes syncing on its own.
- When something goes wrong, the app says what and what to do next.

## Not goals (for now)

- Hosted or cloud nodes.
- Becoming a general-purpose container manager.
- Collecting any user data.

## Open questions

### Who is v1 for? — Open

Options: hobbyists who want their own node; home stakers running validators;
developers who want a local RPC.

Suggestion: hobbyists first. They were most of NiceNode's users, and they need
a node that syncs rather than validator tooling. Staking can come later.

### Is Windows needed for v1? — Open

The first milestone names Linux and macOS. Windows adds a third VM setup to
debug and test.

Suggestion: leave Windows out of v1 and revisit once sync is reliable on Linux
and macOS. Keep the existing Windows code working where it costs little.

### Do Layer 2 nodes stay? — Open

The bundled specs include several Layer 2 nodes (Base, Optimism, Arbitrum,
Starknet via Pathfinder, and others) and some non-Ethereum services (Farcaster
Hubble, Home Assistant, Minecraft). Each one is more to keep updated and test.

Suggestion: hide Layer 2 and non-Ethereum nodes from the add-node flow for v1,
without deleting the specs, and decide later per node whether to bring it
back.

### Free only, or paid services later? — Open

Options: free and open source only; a free open-source app plus optional paid
services later (for example alerts, remote monitoring, support).

Suggestion: keep v1 completely free with no paid features, and revisit only
once there is an active user base.

### Which backend runs the clients? — Open

Options: keep NiceNode's own Podman-based engine; build on
[Eth Docker](https://github.com/ethstaker/eth-docker) (Docker Compose
based, widely used by home stakers); or run native client binaries.

Suggestion: decide after the sync benchmark comparing NiceNode's current setup
with a Docker VM setup has been rerun over 90 minutes or more on a steady
connection.

### Other open items

- **Electron or Tauri?** Tauri would cut memory use, but it's a rewrite of the
  main process. Not before v1.
- **Which UI improvements go in first?** Candidates include a low-peers
  warning banner and a one-step "add Ethereum node" flow.

## Possible long-term directions

- Eth Docker integration.
- Migration from Electron to Tauri.
- Lower memory and CPU use.
- Private connection to your node from elsewhere.
- A local MCP server so AI tools can use your own node.
