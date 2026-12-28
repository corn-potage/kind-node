#!/usr/bin/env bash
# KindNode storage benchmark for macOS.
#
# Compares how fast an Ethereum node's database can be on the same Mac when it
# runs natively, in Podman (5.4.0 as NiceNode ships it, and 6.1.0), and in
# Docker Desktop (what Eth Docker uses), with the data either in a shared Mac
# folder or inside the Linux VM.
#
#   ./kindbench.sh check                 # show what is installed, change nothing
#   ./kindbench.sh disk  [setup ...]     # phase 1: fio disk test (~10 min per setup)
#   ./kindbench.sh sync  [setup ...]     # phase 2: real geth+lighthouse sync, time boxed
#   ./kindbench.sh report                # print result tables again
#   ./kindbench.sh cleanup               # remove everything this script created
#
# Setups (default: all that can run on this Mac):
#   native                 fio / geth directly on macOS, no VM
#   podman54-shared        Podman 5.4.0, data in a shared Mac folder (what NiceNode does)
#   podman61-shared        Podman 6.1.0 (libkrun), data in a shared Mac folder
#   podman61-vm            Podman 6.1.0 (libkrun), data in a volume inside the VM
#   docker-shared          Docker Desktop, data in a shared Mac folder (bind mount)
#   docker-vm              Docker Desktop, data in a named volume (what Eth Docker does)
# Optional, not in the default list:
#   podman61-applehv-shared  Podman 6.1.0 with the older applehv engine, shared folder
#   podman54-vm              Podman 5.4.0, data inside the VM
#
# Safety: Podman is downloaded into $KB_HOME and runs with its own config and
# machine folders, so your existing Podman machines are never seen or touched.
# Docker runs only containers and volumes named kb-*. Nothing is installed
# system-wide. Written for the bash 3.2 that ships with macOS.

set -euo pipefail

# ---------------------------------------------------------------- settings
KB_HOME="${KB_HOME:-$HOME/kindbench}"          # put this on the disk you want to test
KB_CPUS="${KB_CPUS:-4}"                        # Podman VM CPUs (match Docker Desktop's setting)
KB_MEM="${KB_MEM:-8192}"                       # Podman VM memory in MiB (match Docker Desktop)
KB_VM_DISK="${KB_VM_DISK:-200}"                # Podman VM disk in GB (sparse, grows as used)
KB_FIO_SIZE="${KB_FIO_SIZE:-4G}"               # test file size
KB_FIO_RUNTIME="${KB_FIO_RUNTIME:-60}"         # seconds per fio job (4 jobs)
KB_REPEAT="${KB_REPEAT:-1}"                    # disk test repetitions per setup
KB_SYNC_MINUTES="${KB_SYNC_MINUTES:-120}"      # time box per setup for the sync test
KB_CHAIN="${KB_CHAIN:-hoodi}"                  # hoodi | mainnet | sepolia
KB_SYNCMODE="${KB_SYNCMODE:-full}"             # full (clean block metric) | snap
KB_GETH_CACHE="${KB_GETH_CACHE:-2048}"
KB_GETH_IMAGE="${KB_GETH_IMAGE:-docker.io/ethereum/client-go:v1.17.12}"
KB_LH_IMAGE="${KB_LH_IMAGE:-docker.io/sigp/lighthouse:v9.0.0}"    # v9+ needed for Hoodi's Gloas fork (2026-12-15)
KB_FIO_IMAGE="${KB_FIO_IMAGE:-docker.io/library/alpine:3.21}"
KB_CHECKPOINT_URL="${KB_CHECKPOINT_URL:-}"     # default chosen per chain below

PODMAN_OLD="5.4.0"
PODMAN_NEW="6.1.0"
PODMAN_URL="https://github.com/podman-container-tools/podman/releases/download"

DEFAULT_SETUPS="native podman54-shared podman61-shared podman61-vm docker-shared docker-vm"
ALL_SETUPS="$DEFAULT_SETUPS podman61-applehv-shared podman54-vm"

RESULTS="$KB_HOME/results"
DISK_CSV="$RESULTS/disk.csv"
SYNC_CSV="$RESULTS/sync.csv"

# ---------------------------------------------------------------- helpers
log()  { printf '\033[1;34m[kindbench]\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m[kindbench] warning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[kindbench] error:\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
now()  { date +%s; }

require_mac() {
  [ "$(uname -s)" = "Darwin" ] || die "this script is for macOS"
  [ "$(uname -m)" = "arm64" ] || warn "not Apple Silicon; Podman 6 libkrun needs arm64, Podman setups may fail"
}

setup_kind() {   # native | podman | docker
  case "$1" in
    native) echo native ;;
    podman*) echo podman ;;
    docker*) echo docker ;;
    *) die "unknown setup: $1 (choose from: $ALL_SETUPS)" ;;
  esac
}
setup_storage() { case "$1" in *-vm) echo vm ;; native) echo native ;; *) echo shared ;; esac; }
setup_podman_version() { case "$1" in podman54*) echo "$PODMAN_OLD" ;; podman61*) echo "$PODMAN_NEW" ;; esac; }
setup_podman_provider() {
  case "$1" in
    *applehv*) echo applehv ;;
    podman54*) echo applehv ;;   # 5.4 default on Mac, what NiceNode used
    podman61*) echo libkrun ;;   # 6.x default on Mac
  esac
}

free_gb() { df -g "$1" | awk 'NR==2 {print $4}'; }

# ---------------------------------------------------------------- podman (isolated)
# Each Podman version lives in $KB_HOME/podman-<ver>, with its own XDG config
# and data folders, so `podman machine` there cannot see your own machines.

podman_root() { echo "$KB_HOME/podman-$1"; }

# The installer's krunkit only looks for libkrun in /opt/podman/lib and
# /opt/homebrew/lib, so unpacked anywhere else it aborts at launch. Add an rpath
# to the lib folder next to it and re-sign it locally (ad hoc) with the same
# entitlements krunkit ships with upstream.
podman_patch_krunkit() {   # root bindir
  local root="$1" k="$2/krunkit"
  [ -f "$k" ] || return 0
  [ -f "$root/krunkit-patched" ] && return 0
  have install_name_tool || die "needs Apple's command line tools for Podman 6 (run: xcode-select --install)"
  if ! otool -l "$k" | grep '@executable_path/../lib' >/dev/null; then
    install_name_tool -add_rpath "@executable_path/../lib" "$k" 2>/dev/null
  fi
  cat > "$root/krunkit.entitlements" <<'EOF2'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.hypervisor</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
</dict>
</plist>
EOF2
  codesign --force --sign - --entitlements "$root/krunkit.entitlements" "$k" 2>/dev/null \
    || die "could not re-sign $k"
  touch "$root/krunkit-patched"
}

podman_install() {   # version
  local ver="$1" root pkg bindir
  root="$(podman_root "$ver")"
  if [ -f "$root/bindir" ] && [ -x "$(cat "$root/bindir")/podman" ]; then
    podman_patch_krunkit "$root" "$(cat "$root/bindir")"
    return 0
  fi
  mkdir -p "$root"
  pkg="$root/podman-installer-macos-arm64.pkg"
  log "downloading Podman $ver (official installer, unpacked locally, not installed)"
  curl -fL --retry 3 -o "$pkg" "$PODMAN_URL/v$ver/podman-installer-macos-arm64.pkg"
  rm -rf "$root/x"
  pkgutil --expand-full "$pkg" "$root/x" >/dev/null
  bindir="$(dirname "$(find "$root/x" -type f -path '*/bin/podman' | head -1)")"
  [ -x "$bindir/podman" ] || die "could not find podman inside the Podman $ver installer"
  echo "$bindir" > "$root/bindir"
  podman_patch_krunkit "$root" "$bindir"
}

podman_machine_name() { echo "kb-$(echo "$1" | sed 's/-shared$//; s/-vm$//')"; }  # kb-podman54, kb-podman61-applehv

# Runs the isolated podman for a setup: pod <setup> <args...>
pod() {
  local setup="$1"; shift
  local ver prov root bindir name
  ver="$(setup_podman_version "$setup")"; prov="$(setup_podman_provider "$setup")"
  root="$(podman_root "$ver")"; bindir="$(cat "$root/bindir")"
  name="$(podman_machine_name "$setup")"
  mkdir -p "$root/config" "$root/data"
  cat > "$root/containers.conf" <<EOF
[engine]
helper_binaries_dir = ["$bindir"]
[machine]
provider = "$prov"
EOF
  # Before `machine init` there is no connection to name yet.
  local conn="$name"; [ -n "${KB_NOCONN:-}" ] && conn=""
  env XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" \
    CONTAINERS_CONF="$root/containers.conf" CONTAINERS_MACHINE_PROVIDER="$prov" \
    ${conn:+CONTAINER_CONNECTION="$conn"} \
    "$bindir/podman" "$@"
}

podman_up() {   # setup
  local setup="$1" name
  podman_install "$(setup_podman_version "$setup")"
  name="$(podman_machine_name "$setup")"
  if ! pod "$setup" machine inspect "$name" >/dev/null 2>&1; then
    log "creating Podman VM $name ($(setup_podman_provider "$setup"), rootful like NiceNode, ${KB_CPUS} CPU, ${KB_MEM} MiB)"
    # Default volumes share \$HOME and /Volumes into the VM, as NiceNode's VM does.
    # The VM image is ~900 MB from quay.io; retry if the download drops,
    # removing any half-created machine first.
    local try
    for try in 1 2 3; do
      if KB_NOCONN=1 pod "$setup" machine init --rootful \
           --cpus "$KB_CPUS" --memory "$KB_MEM" --disk-size "$KB_VM_DISK" "$name"; then
        break
      fi
      KB_NOCONN=1 pod "$setup" machine rm -f "$name" >/dev/null 2>&1 || true
      [ "$try" -lt 3 ] || die "could not create Podman VM $name (download kept failing; check the network and rerun)"
      warn "creating $name failed (try $try of 3), retrying in 10 s"
      sleep 10
    done
  fi
  if ! pod "$setup" machine inspect --format '{{.State}}' "$name" 2>/dev/null | grep running >/dev/null; then
    # Apply KB_CPUS / KB_MEM to a VM made by an earlier run (only possible while it is stopped).
    pod "$setup" machine set --cpus "$KB_CPUS" --memory "$KB_MEM" "$name" >/dev/null \
      || warn "could not resize $name to ${KB_MEM} MiB; it keeps its old size"
    log "starting Podman VM $name"
    pod "$setup" machine start "$name" >/dev/null
  fi
  pod "$setup" info --format '{{.Version.Version}}' >/dev/null || die "Podman VM $name is not answering"
  log "Podman VM $name: $(pod "$setup" machine inspect --format '{{.Resources.CPUs}} CPU, {{.Resources.Memory}} MiB' "$name" 2>/dev/null)"
}

podman_down() {
  local setup="$1"
  pod "$setup" machine stop "$(podman_machine_name "$setup")" >/dev/null 2>&1 || true
}

# ---------------------------------------------------------------- docker
docker_ok() {
  have docker || return 1
  docker info >/dev/null 2>&1 || return 1
  # podman-mac-helper (installed by NiceNode/Podman Desktop) can point `docker` at Podman.
  docker info --format '{{.OperatingSystem}}' 2>/dev/null | grep -i 'docker desktop' >/dev/null || {
    warn "the docker command is not talking to Docker Desktop ($(docker info --format '{{.OperatingSystem}}' 2>/dev/null)); results may not be Docker's"
  }
  return 0
}

# ---------------------------------------------------------------- engine wrapper
# ctr <setup> <args...> runs the right container CLI for the setup.
ctr() {
  local setup="$1"; shift
  case "$(setup_kind "$setup")" in
    podman) pod "$setup" "$@" ;;
    docker) docker "$@" ;;
  esac
}

engine_up() {
  case "$(setup_kind "$1")" in
    podman) podman_up "$1" ;;
    docker) docker_ok || die "Docker Desktop is not running" ;;
    native) : ;;
  esac
}
engine_down() { case "$(setup_kind "$1")" in podman) podman_down "$1" ;; esac; }

engine_label() {
  case "$(setup_kind "$1")" in
    podman) echo "podman $(setup_podman_version "$1") $(setup_podman_provider "$1")" ;;
    docker) echo "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)" ;;
    native) echo "macOS $(sw_vers -productVersion)" ;;
  esac
}

# Returns a -v argument value for a data location: a named volume (fresh) or a host folder.
data_mount() {   # setup purpose -> prints "src"
  local setup="$1" purpose="$2" vol dir
  if [ "$(setup_storage "$setup")" = "vm" ]; then
    vol="kb-$purpose"
    ctr "$setup" volume rm -f "$vol" >/dev/null 2>&1 || true
    ctr "$setup" volume create "$vol" >/dev/null
    echo "$vol"
  else
    dir="$KB_HOME/data/$setup/$purpose"
    rm -rf "$dir"; mkdir -p "$dir"
    echo "$dir"
  fi
}
data_release() {
  local setup="$1" purpose="$2"
  if [ "$(setup_storage "$setup")" = "vm" ]; then
    ctr "$setup" volume rm -f "kb-$purpose" >/dev/null 2>&1 || true
  else
    rm -rf "$KB_HOME/data/$setup/$purpose"
  fi
}

# ---------------------------------------------------------------- phase 1: fio
write_fio_job() {
  mkdir -p "$KB_HOME/jobs"
  # Four patterns a node database leans on. ${KB_*} are expanded by fio from the environment.
  cat > "$KB_HOME/jobs/kindbench.fio" <<'EOF'
[global]
ioengine=psync
directory=${KB_DIR}
filename=kindbench-fio.dat
size=${KB_SIZE}
direct=${KB_DIRECT}
time_based=1
runtime=${KB_RUNTIME}
ramp_time=5
group_reporting=1

; state reads: small random reads, several threads
[randread-4k]
rw=randread
bs=4k
numjobs=4
stonewall

; database commits: small writes, each followed by fsync
[randwrite-4k-fsync]
rw=randwrite
bs=4k
fsync=1
numjobs=1
stonewall

; compaction-like mixed load
[mixed-16k-70read]
rw=randrw
rwmixread=70
bs=16k
numjobs=4
stonewall

; ancient/freezer and compaction output: big sequential writes
[seqwrite-1m]
rw=write
bs=1m
numjobs=1
end_fsync=1
stonewall
EOF
}

# Run fio for one setup; prints the JSON to stdout. Arg 2: 1 (O_DIRECT) or 0 (page cache).
fio_once() {
  local setup="$1" direct="$2" src
  case "$(setup_kind "$setup")" in
    native)
      src="$(data_mount "$setup" fio)"
      KB_DIR="$src" KB_SIZE="$KB_FIO_SIZE" KB_DIRECT="$direct" KB_RUNTIME="$KB_FIO_RUNTIME" \
        fio --output-format=json "$KB_HOME/jobs/kindbench.fio"
      ;;
    *)
      src="$(data_mount "$setup" fio)"
      ctr "$setup" run --rm \
        -v "$src:/data" -v "$KB_HOME/jobs:/jobs:ro" \
        -e KB_DIR=/data -e KB_SIZE="$KB_FIO_SIZE" -e KB_DIRECT="$direct" -e KB_RUNTIME="$KB_FIO_RUNTIME" \
        "$KB_FIO_IMAGE" sh -c 'apk add -q --no-cache fio >/dev/null 2>&1 && fio --output-format=json /jobs/kindbench.fio'
      ;;
  esac
}

# Pull the numbers we care about out of fio JSON into one CSV row tail.
fio_summarize() {   # json-file -> "rr_iops,fsync_iops,fsync_p99_ms,mixed_iops,seq_mbps"
  jq -r '
    def job(n): .jobs[] | select(.jobname == n);
    [
      (job("randread-4k").read.iops | floor),
      (job("randwrite-4k-fsync").write.iops | floor),
      ((job("randwrite-4k-fsync").sync.lat_ns.percentile["99.000000"] // 0) / 1e4 | floor / 100),
      ((job("mixed-16k-70read") | .read.iops + .write.iops) | floor),
      ((job("seqwrite-1m").write.bw_bytes / 1048576) | floor)
    ] | @csv' "$1"
}

disk_one() {
  local setup="$1" rep direct out label row
  if [ "$setup" = native ] && ! have fio; then
    warn "skipping native: fio not installed (brew install fio)"; return 0
  fi
  write_fio_job
  engine_up "$setup"
  label="$(engine_label "$setup")"
  for rep in $(seq 1 "$KB_REPEAT"); do
    out="$RESULTS/fio-$setup-$rep.json"
    direct=1
    log "[$setup] fio run $rep/$KB_REPEAT (about $((4 * (KB_FIO_RUNTIME + 5) / 60 + 1)) min after the $KB_FIO_SIZE file is laid out)"
    if ! fio_once "$setup" 1 > "$out.raw" 2>"$out.err" || ! sed -n '/^{/,$p' "$out.raw" > "$out" || ! jq -e '.jobs | length == 4' "$out" >/dev/null 2>&1; then
      warn "[$setup] O_DIRECT not supported here, rerunning through the page cache (marked 'cached'; reads will look better than they are)"
      direct=0
      fio_once "$setup" 0 > "$out.raw" 2>"$out.err" || { cat "$out.err" >&2; die "[$setup] fio failed"; }
      sed -n '/^{/,$p' "$out.raw" > "$out"
    fi
    rm -f "$out.raw"
    row="$(fio_summarize "$out")"
    echo "$(date -u +%FT%TZ),$setup,\"$label\",$(setup_storage "$setup"),$([ $direct = 1 ] && echo direct || echo cached),$rep,$row" >> "$DISK_CSV"
    data_release "$setup" fio
  done
  engine_down "$setup"
}

# ---------------------------------------------------------------- phase 2: real sync
default_checkpoint() {
  case "$KB_CHAIN" in
    hoodi)   echo "https://checkpoint-sync.hoodi.ethpandaops.io" ;;
    sepolia) echo "https://checkpoint-sync.sepolia.ethpandaops.io" ;;
    mainnet) echo "https://mainnet.checkpoint.sigp.io" ;;
    *) die "unknown chain $KB_CHAIN" ;;
  esac
}

rpc_sync_status() {   # -> "currentBlock" (0 if not answering) ; full JSON appended to $2
  local resp
  resp="$(curl -s -m 5 -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"eth_syncing","params":[]}' http://127.0.0.1:18545 || true)"
  [ -n "$resp" ] || { echo 0; return; }
  echo "$resp" >> "$2"
  local cur
  cur="$(echo "$resp" | jq -r 'if .result == false then "synced" else (.result.currentBlock // "0x0") end' 2>/dev/null || echo 0)"
  if [ "$cur" = "synced" ]; then
    cur="$(curl -s -m 5 -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' http://127.0.0.1:18545 | jq -r .result)"
  fi
  printf '%d\n' "$cur" 2>/dev/null || echo 0
}

cl_alive() {   # setup native-pid
  if [ "$(setup_kind "$1")" = native ]; then kill -0 "$2" 2>/dev/null; return; fi
  # "restarting" counts as alive: --restart on-failure retries a failed checkpoint download.
  case "$(ctr "$1" inspect --format '{{.State.Status}}' kb-lh 2>/dev/null)" in
    running|restarting|created) return 0 ;;
    *) return 1 ;;
  esac
}

sync_cleanup_ctr() {
  local setup="$1"
  ctr "$setup" rm -f kb-geth kb-lh >/dev/null 2>&1 || true
  ctr "$setup" network rm kb-net >/dev/null 2>&1 || true
}

sync_one() {
  local setup="$1" kind ckpt jwtdir gethsrc lhsrc timeline raw start end t cur first10 label
  local gpid="" lpid=""
  kind="$(setup_kind "$setup")"
  ckpt="${KB_CHECKPOINT_URL:-$(default_checkpoint)}"
  jwtdir="$KB_HOME/jwt"; mkdir -p "$jwtdir"
  [ -f "$jwtdir/jwt.hex" ] || openssl rand -hex 32 > "$jwtdir/jwt.hex"
  timeline="$RESULTS/sync-$setup-timeline.csv"; raw="$RESULTS/sync-$setup-raw.jsonl"
  : > "$raw"; echo "elapsed_s,block" > "$timeline"

  engine_up "$setup"
  # Leftovers from an interrupted run would hold the RPC port.
  [ "$kind" = native ] || sync_cleanup_ctr "$setup"
  if docker_ok 2>/dev/null; then docker rm -f kb-geth kb-lh >/dev/null 2>&1 || true; fi
  if curl -s -m 2 http://127.0.0.1:18545 >/dev/null 2>&1; then die "something already listens on 127.0.0.1:18545"; fi

  label="$(engine_label "$setup")"
  gethsrc="$(data_mount "$setup" geth)"; lhsrc="$(data_mount "$setup" lighthouse)"

  local geth_args="--$KB_CHAIN --syncmode $KB_SYNCMODE --cache $KB_GETH_CACHE --http --http.port 8545 --http.api eth,net --authrpc.port 8551 --authrpc.jwtsecret JWT --datadir DATA"
  local lh_args="bn --network $KB_CHAIN --checkpoint-sync-url $ckpt --execution-jwt JWT --datadir DATA"

  if [ "$kind" = native ]; then
    have geth || die "native sync needs geth on PATH (brew install ethereum)"
    have lighthouse || die "native sync needs lighthouse on PATH (see README)"
    # shellcheck disable=SC2086
    geth $(echo "$geth_args" | sed "s#JWT#$jwtdir/jwt.hex#; s#DATA#$gethsrc#; s#8545#18545#; s#8551#18551#") \
      > "$RESULTS/sync-$setup-geth.log" 2>&1 & gpid=$!
    # shellcheck disable=SC2086
    lighthouse $(echo "$lh_args" | sed "s#JWT#$jwtdir/jwt.hex#; s#DATA#$lhsrc#") --execution-endpoint http://127.0.0.1:18551 \
      > "$RESULTS/sync-$setup-lighthouse.log" 2>&1 & lpid=$!
  else
    sync_cleanup_ctr "$setup"
    ctr "$setup" network create kb-net >/dev/null
    # shellcheck disable=SC2086
    ctr "$setup" run -d --name kb-geth --network kb-net -p 127.0.0.1:18545:8545 \
      -v "$gethsrc:/data" -v "$jwtdir:/jwt:ro" "$KB_GETH_IMAGE" \
      $(echo "$geth_args" | sed 's#JWT#/jwt/jwt.hex#; s#DATA#/data#') \
      --http.addr 0.0.0.0 --http.vhosts '*' --authrpc.addr 0.0.0.0 --authrpc.vhosts '*' >/dev/null
    # shellcheck disable=SC2086
    # Retry if the checkpoint state download fails (it is a few hundred MB).
    ctr "$setup" run -d --name kb-lh --network kb-net --restart on-failure:5 \
      -v "$lhsrc:/data" -v "$jwtdir:/jwt:ro" "$KB_LH_IMAGE" \
      lighthouse $(echo "$lh_args" | sed 's#JWT#/jwt/jwt.hex#; s#DATA#/data#') \
      --execution-endpoint http://kb-geth:8551 >/dev/null
  fi

  start="$(now)"; end=$((start + KB_SYNC_MINUTES * 60)); first10=""
  log "[$setup] syncing $KB_CHAIN ($KB_SYNCMODE) for $KB_SYNC_MINUTES min; progress in $timeline"
  local cl_dead=""
  while [ "$(now)" -lt "$end" ]; do
    sleep 60
    t=$(( $(now) - start ))
    if ! cl_alive "$setup" "$lpid"; then
      echo >&2
      warn "[$setup] Lighthouse stopped, so geth can't sync. Last lines of its log:"
      if [ "$kind" = native ]; then tail -5 "$RESULTS/sync-$setup-lighthouse.log" >&2
      else
        ctr "$setup" logs --tail 5 kb-lh >&2 2>&1 || true
        if [ "$(ctr "$setup" inspect --format '{{.State.OOMKilled}}' kb-lh 2>/dev/null)" = true ]; then
          warn "[$setup] Lighthouse was killed for running out of memory; give the VM more memory or lower KB_GETH_CACHE"
        fi
      fi
      cl_dead=1; break
    fi
    cur="$(rpc_sync_status "$setup" "$raw")"
    echo "$t,$cur" >> "$timeline"
    [ -z "$first10" ] && [ "$t" -ge 600 ] && first10="$cur"
    printf '\r[kindbench] [%s] %3d min  block %s   ' "$setup" $((t / 60)) "$cur" >&2
  done
  echo >&2

  local size=""
  if [ "$kind" = native ]; then
    kill "$lpid" "$gpid" 2>/dev/null || true; wait "$lpid" "$gpid" 2>/dev/null || true
    size="$(du -sk "$gethsrc" | awk '{print int($1/1024)}')"
  else
    ctr "$setup" logs kb-geth > "$RESULTS/sync-$setup-geth.log" 2>&1 || true
    ctr "$setup" logs kb-lh   > "$RESULTS/sync-$setup-lighthouse.log" 2>&1 || true
    size="$(ctr "$setup" run --rm -v "$gethsrc:/data" "$KB_FIO_IMAGE" du -sm /data 2>/dev/null | awk '{print $1}')"
    ctr "$setup" stop -t 60 kb-lh kb-geth >/dev/null 2>&1 || true
    sync_cleanup_ctr "$setup"
  fi
  # Blocks after minute 10 leave out the network-bound header download at the start.
  if [ -n "$cl_dead" ]; then
    echo "$(date -u +%FT%TZ),$setup,\"$label\",$(setup_storage "$setup"),$KB_CHAIN,$KB_SYNCMODE,$((t / 60)),${cur:-0} (lighthouse died),0,${size:-0}" >> "$SYNC_CSV"
  else
    echo "$(date -u +%FT%TZ),$setup,\"$label\",$(setup_storage "$setup"),$KB_CHAIN,$KB_SYNCMODE,$KB_SYNC_MINUTES,$cur,$((cur - ${first10:-0})),${size:-0}" >> "$SYNC_CSV"
  fi
  data_release "$setup" geth; data_release "$setup" lighthouse
  engine_down "$setup"
}

# ---------------------------------------------------------------- commands
pick_setups() {   # args -> list, or the default list filtered by what is available
  if [ $# -gt 0 ]; then
    local s; for s in "$@"; do setup_kind "$s" >/dev/null; done
    echo "$*"; return
  fi
  local out="" s
  for s in $DEFAULT_SETUPS; do
    case "$(setup_kind "$s")" in
      native) [ "${KB_PHASE:-}" = sync ] && ! have geth && { warn "skipping native: geth not installed"; continue; }
              [ "${KB_PHASE:-}" = disk ] && ! have fio && { warn "skipping native: fio not installed (brew install fio)"; continue; } ;;
      docker) docker_ok 2>/dev/null || { warn "skipping $s: Docker Desktop not running"; continue; } ;;
    esac
    out="$out $s"
  done
  echo "$out"
}

preflight() {   # phase
  require_mac
  have jq || die "needs jq (brew install jq)"
  mkdir -p "$RESULTS"
  [ -f "$DISK_CSV" ] || echo "time,setup,engine,storage,io,run,randread4k_iops,fsync_write4k_iops,fsync_p99_ms,mixed16k_iops,seqwrite_mbps" > "$DISK_CSV"
  [ -f "$SYNC_CSV" ] || echo "time,setup,engine,storage,chain,syncmode,minutes,final_block,blocks_after_10min,geth_data_mb" > "$SYNC_CSV"
  local free; free="$(free_gb "$KB_HOME")"
  if [ "$1" = disk ] && [ "$free" -lt 15 ]; then die "need ~15 GB free at $KB_HOME, have ${free} GB"; fi
  if [ "$1" = sync ] && [ "$free" -lt 150 ]; then warn "only ${free} GB free at $KB_HOME; a long or mainnet sync can need more"; fi
  if have podman && podman machine list --format '{{.Name}} {{.Running}}' 2>/dev/null | grep true >/dev/null; then
    warn "one of your own Podman machines is running. It is left alone, but stop it for fair numbers: podman machine stop"
  fi
  log "results go to $RESULTS (keep the Mac plugged in, awake, and otherwise idle)"
}

cmd_check() {
  require_mac
  echo "Mac:        $(sysctl -n machdep.cpu.brand_string), $(( $(sysctl -n hw.memsize) / 1073741824 )) GB RAM, macOS $(sw_vers -productVersion)"
  echo "Bench dir:  $KB_HOME ($(df -h "$(dirname "$KB_HOME")" | awk 'NR==2{print $4}') free on $(df "$(dirname "$KB_HOME")" | awk 'NR==2{print $1}'))"
  echo "jq:         $(have jq && echo yes || echo 'missing: brew install jq')"
  echo "fio:        $(have fio && fio --version || echo 'missing (only needed for native): brew install fio')"
  echo "docker:     $(docker_ok 2>/dev/null && docker info --format '{{.OperatingSystem}} {{.ServerVersion}}, {{.NCPU}} CPU, {{.MemTotal}} bytes' || echo 'Docker Desktop not running (docker setups will be skipped)')"
  echo "your podman: $(have podman && podman --version || echo 'not installed (fine, the script downloads its own)')"
  echo "geth:       $(have geth && geth version 2>/dev/null | head -2 | tail -1 || echo 'missing (only for native sync): brew install ethereum')"
  echo "lighthouse: $(have lighthouse && lighthouse --version | head -1 || echo 'missing (only for native sync)')"
}

cmd_report() {
  if [ -f "$DISK_CSV" ]; then
    echo; echo "== Disk test (higher is better, except fsync_p99_ms)"
    column -s, -t < "$DISK_CSV" | sed 's/"//g'
  fi
  if [ -f "$SYNC_CSV" ]; then
    echo; echo "== Sync test (more blocks is better)"
    column -s, -t < "$SYNC_CSV" | sed 's/"//g'
  fi
}

cmd_cleanup() {
  require_mac
  local s ver
  for s in podman54-shared podman61-shared podman61-applehv-shared; do
    ver="$(setup_podman_version "$s")"
    [ -f "$(podman_root "$ver")/bindir" ] || continue
    pod "$s" machine rm -f "$(podman_machine_name "$s")" >/dev/null 2>&1 || true
  done
  if docker_ok 2>/dev/null; then
    docker rm -f kb-geth kb-lh >/dev/null 2>&1 || true
    docker network rm kb-net >/dev/null 2>&1 || true
    docker volume rm -f kb-fio kb-geth kb-lighthouse >/dev/null 2>&1 || true
  fi
  log "removed kindbench VMs, containers and volumes"
  read -r -p "Also delete $KB_HOME except results/? [y/N] " a
  if [ "$a" = y ] || [ "$a" = Y ]; then
    find "$KB_HOME" -mindepth 1 -maxdepth 1 ! -name results -exec rm -rf {} +
    log "deleted; results kept in $RESULTS"
  fi
}

main() {
  local cmd="${1:-help}"; [ $# -gt 0 ] && shift
  case "$cmd" in
    check)   cmd_check ;;
    disk)    KB_PHASE=disk; preflight disk; for s in $(pick_setups "$@"); do disk_one "$s"; done; cmd_report ;;
    sync)    KB_PHASE=sync; preflight sync; for s in $(pick_setups "$@"); do sync_one "$s"; done; cmd_report ;;
    report)  cmd_report ;;
    cleanup) cmd_cleanup ;;
    *)       sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//' ;;
  esac
}

main "$@"
