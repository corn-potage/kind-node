/**
 * The container operations KindNode needs, independent of the engine that
 * runs them. Podman is the only implementation today
 * (`podman/podmanRuntime.ts`). Lifecycle, health and storage code use this
 * interface so another engine, or a fake one in tests, can stand in without
 * changing how nodes are managed.
 */

export type ContainerPort = {
  /** Host and container port, which are always the same for node clients. */
  port: number;
  protocol: 'tcp' | 'udp';
  /** Bind on 127.0.0.1 only. */
  local: boolean;
  /** Leave the protocol out of the mapping (the engine's default is tcp). */
  omitProtocol?: boolean;
};

export type ContainerVolume = {
  source: string;
  target: string;
  /** Engine-specific suffix such as SELinux relabelling (`z`). */
  options?: string;
};

export type ContainerNetwork = { name: string; alias?: string };

/**
 * Everything needed to create one container. Builders in
 * `containerSpec.ts` produce this from a node record, and the runtime turns
 * it into engine arguments, so a spec can be checked before anything runs.
 */
export type ContainerSpec = {
  name: string;
  image: string;
  /** Run in the background and return the container ID. */
  detached: boolean;
  /** `NAME=value` entries. */
  env: string[];
  network?: ContainerNetwork;
  volumes: ContainerVolume[];
  ports: ContainerPort[];
  /** Trusted extra engine flags from the bundled node specification. */
  engineArgs: string[];
  /** User namespace flags for managed storage. */
  userNamespaceArgs: string[];
  labels: Record<string, string>;
  /** Arguments passed to the image's entry point. */
  command: string[];
};

export type ContainerMount = {
  type: string;
  source: string;
  destination: string;
};

export type ContainerDetails = {
  id: string;
  running: boolean;
  oomKilled?: boolean;
  exitCode?: number;
  /** The image ID the container was created from. */
  imageId?: string;
  image?: string;
  labels: Record<string, string>;
  command?: string[];
  mounts: ContainerMount[];
};

export type ContainerListing = { id: string; names: string[] };

export type ContainerUsage = {
  id: string;
  name: string;
  cpuPercent: number;
  memoryPercent: number;
};

/** A local image: its ID and any registry digests it is known by. */
export type ImageIdentity = {
  id: string;
  digests: string[];
  labels: Record<string, string>;
};

export type NetworkListing = {
  id: string;
  name: string;
  labels: Record<string, string>;
};

export type ContainerEvent = { id: string; status: 'start' | 'died' };

export type Subscription = { stop: () => void };

export interface ContainerRuntime {
  /** Shown in messages, for example "Podman". */
  readonly displayName: string;
  /** Starts the engine (and its VM where needed). Resolves true when ready. */
  prepare(): Promise<boolean>;
  isInstalled(): Promise<boolean>;
  isReady(): Promise<boolean>;

  /** Creates and starts a container. Resolves with the engine's output. */
  run(spec: ContainerSpec): Promise<string>;
  /** A copyable shell command for people to read, never for execution. */
  formatRunCommand(spec: ContainerSpec): string;
  stop(reference: string, options?: { ignoreMissing?: boolean }): Promise<void>;
  remove(
    reference: string,
    options?: { ignoreMissing?: boolean },
  ): Promise<void>;
  /** Rejects if the container does not exist. */
  inspect(reference: string): Promise<ContainerDetails>;
  /** Every container, running or not. */
  list(): Promise<ContainerListing[]>;
  usage(): Promise<ContainerUsage[]>;

  imageExists(reference: string): Promise<boolean>;
  pullImage(reference: string): Promise<void>;
  /** Rejects if the image is not available locally. */
  inspectImage(reference: string): Promise<ImageIdentity>;
  /** Adds a tag, which keeps the image when its original tag moves. */
  tagImage(id: string, reference: string): Promise<void>;
  /** Removes one tag. The image stays while other tags or containers use it. */
  untagImage(reference: string): Promise<void>;

  listNetworks(): Promise<NetworkListing[]>;
  createNetwork(name: string, labels: Record<string, string>): Promise<void>;
  removeNetwork(id: string): Promise<void>;

  /**
   * Streams container starts and exits. `onClose` runs once when the stream
   * ends for any reason, so the caller can reconnect.
   */
  watchEvents(
    onEvent: (event: ContainerEvent) => void,
    handlers: { onOpen?: () => void; onClose: (code: number | null) => void },
  ): Subscription;
  /** Follows the newest log lines of a container. */
  recentLogs(reference: string, lines: number): Promise<string>;
  followLogs(reference: string, onLine: (line: string) => void): Subscription;
}

let runtime: ContainerRuntime | undefined;
let loadDefault: (() => ContainerRuntime) | undefined;

/** Registers how to create the default runtime, without importing it here. */
export const setDefaultContainerRuntime = (load: () => ContainerRuntime) => {
  loadDefault = load;
};

export const getContainerRuntime = (): ContainerRuntime => {
  if (!runtime) {
    if (!loadDefault) throw new Error('No container runtime is configured.');
    runtime = loadDefault();
  }
  return runtime;
};

/** Replaces the runtime, for tests. Pass undefined to restore the default. */
export const setContainerRuntime = (next: ContainerRuntime | undefined) => {
  runtime = next;
};
