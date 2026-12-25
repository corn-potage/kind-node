# Mac storage benchmark

NiceNode nodes often never finished syncing on Macs. This benchmark finds out
how much of that comes from the container setup, and whether building KindNode
on Eth Docker (Docker with named volumes) would fix it.

It runs the same tests on one Mac in up to six setups:

| Setup | Engine | Where the node data lives | Why it's here |
|---|---|---|---|
| `native` | none | Mac folder | Best the Mac can do |
| `podman54-shared` | Podman 5.4.0, applehv | Mac folder shared into the VM | What NiceNode does today |
| `podman61-shared` | Podman 6.1.0, libkrun | Mac folder shared into the VM | What upgrading Podman alone changes |
| `podman61-vm` | Podman 6.1.0, libkrun | Volume inside the VM | What moving the data changes |
| `docker-shared` | Docker Desktop | Mac folder (bind mount) | Docker with NiceNode's storage layout |
| `docker-vm` | Docker Desktop | Named volume inside the VM | What Eth Docker does |

Two extra setups can be named on the command line: `podman61-applehv-shared`
(separates the Podman version from the VM engine change) and `podman54-vm`.

How to read it: `podman54-shared` vs `podman61-shared` shows what the Podman
version changes, `-shared` vs `-vm` shows what the storage location changes,
`podman` vs `docker` shows the engine, and everything vs `native` shows the cost
of the VM. If `docker-vm` lands close to `native`, Eth Docker looks good on Mac.

## What you need

- An Apple Silicon Mac, plugged in, with nothing heavy running.
- `brew install jq fio` (fio is only needed for the `native` disk test).
- Docker Desktop, if you want the Docker setups. Set its CPUs and memory
  (Settings > Resources) to match the Podman VMs: 4 CPUs and 8 GB by default.
- About 15 GB free for the disk test (each Podman VM takes a few GB, plus a 4 GB test file), 150 GB or more for the sync test.
- Optional for the native sync test: `brew install ethereum` and a Lighthouse
  binary from Lighthouse's GitHub releases on your `PATH`.

You do not need Podman installed. The script downloads the official Podman
5.4.0 and 6.1.0 installers and unpacks them into `~/kindbench` without
installing them. Each version gets its own config and VM folders there, so your
own Podman machines and NiceNode's are never seen or changed. In Docker it only
creates containers, volumes and a network named `kb-*`.

## Run it

```sh
cd bench/mac-storage
./kindbench.sh check          # what's installed, changes nothing
./kindbench.sh disk           # phase 1, about 10 minutes per setup
```

Phase 1 is a disk test with fio, run through each setup. It measures four
patterns a node database depends on: small random reads, small writes that each
wait for `fsync` (database commits), a mixed random load, and large sequential
writes. Read the `fsync_write4k_iops` and `randread4k_iops` columns first: those
are the ones a shared folder usually hurts most.

If phase 1 shows big gaps, phase 2 checks them with a real node:

```sh
./kindbench.sh sync podman54-shared docker-vm native
```

Phase 2 starts geth and Lighthouse from scratch in each setup for a fixed time
(2 hours by default) and records how many blocks geth executed. It uses Hoodi
with geth's full sync, which executes every block from genesis, so blocks per
hour is a direct measure of how fast the node can work. Network speed and peers
vary, so run the setups you compare back to back, and repeat one at the end if
the numbers look odd.

`./kindbench.sh report` prints the tables again. Raw fio JSON, sync timelines
and client logs are in `~/kindbench/results/`. Please send that folder back.

## Settings

Set these as environment variables, for example `KB_SYNC_MINUTES=240 ./kindbench.sh sync`.

| Variable | Default | What it does |
|---|---|---|
| `KB_HOME` | `~/kindbench` | Where everything goes. Point it at an external drive to test that drive. |
| `KB_CPUS`, `KB_MEM` | `4`, `8192` | Podman VM size (MiB) |
| `KB_FIO_SIZE`, `KB_FIO_RUNTIME` | `4G`, `60` | Test file size, seconds per pattern |
| `KB_REPEAT` | `1` | Disk test runs per setup |
| `KB_SYNC_MINUTES` | `120` | Time box per setup in phase 2 |
| `KB_CHAIN`, `KB_SYNCMODE` | `hoodi`, `full` | `mainnet` and `snap` work too; snap sync is the heaviest on random disk access |

## Clean up

```sh
./kindbench.sh cleanup
```

This removes the benchmark's Podman VMs and Docker volumes, then asks before
deleting `~/kindbench` (results are kept).

## Caveats

- Where the shared folder does not support direct I/O, the disk test falls back
  to buffered I/O and marks the row `cached`. Read results on cached rows look
  better than they really are.
- In the container setups geth gets only outgoing peers, while a native geth can
  also accept incoming ones. This can make native sync a little faster for
  reasons unrelated to disk.
