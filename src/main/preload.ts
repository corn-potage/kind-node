import { type IpcRendererEvent, contextBridge, ipcRenderer } from 'electron';
import {
  CHANNELS,
  MAIN_CHANNELS,
  type MainApi,
  type RendererApi,
  type RendererChannel,
  type RendererListener,
  isRendererChannel,
} from '../common/ipc';

type Listener = (...args: unknown[]) => void;
type IpcListener = (event: IpcRendererEvent, args: unknown) => void;

/** The wrapped listeners registered for each renderer listener, by channel. */
const registeredListeners = new Map<string, Map<Listener, IpcListener[]>>();

const forget = (channel: string, func: Listener, wrapped: IpcListener) => {
  const byListener = registeredListeners.get(channel);
  const wrappers = byListener?.get(func)?.filter((w) => w !== wrapped);
  if (!byListener) return;
  if (wrappers?.length) byListener.set(func, wrappers);
  else byListener.delete(func);
};

// The main process sends each message's arguments as one array.
const spread = (args: unknown) => (Array.isArray(args) ? args : []);

const ipc: RendererApi['ipcRenderer'] = {
  on<C extends RendererChannel>(channel: C, listener: RendererListener<C>) {
    const func = listener as Listener;
    if (!isRendererChannel(channel)) {
      console.error('IPC message not on a valid channel!');
      return () => {};
    }
    // Deliberately strip event as it includes `sender`
    const wrapped: IpcListener = (_event, args) => func(...spread(args));
    ipcRenderer.on(channel, wrapped);
    const byListener = registeredListeners.get(channel) ?? new Map();
    byListener.set(func, [...(byListener.get(func) ?? []), wrapped]);
    registeredListeners.set(channel, byListener);
    let isSubscribed = true;
    return () => {
      if (!isSubscribed) return;
      isSubscribed = false;
      ipcRenderer.removeListener(channel, wrapped);
      forget(channel, func, wrapped);
    };
  },
  removeListener<C extends RendererChannel>(
    channel: C,
    listener: RendererListener<C>,
  ) {
    const func = listener as Listener;
    // Removes the wrappers `on` registered, not the renderer function itself.
    for (const wrapped of registeredListeners.get(channel)?.get(func) ?? []) {
      ipcRenderer.removeListener(channel, wrapped);
    }
    registeredListeners.get(channel)?.delete(func);
  },
  removeAllListeners(channel: RendererChannel) {
    if (!isRendererChannel(channel)) return;
    ipcRenderer.removeAllListeners(channel);
    registeredListeners.delete(channel);
  },
};

const calls = Object.fromEntries(
  MAIN_CHANNELS.map((channel) => [
    channel,
    (...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  ]),
) as { [C in keyof MainApi]: RendererApi[C] };

const api: RendererApi = {
  ...calls,
  ipcRenderer: ipc,
  onRuntimeChange: (listener) => {
    const wrapped: IpcListener = (_event, args) => {
      const [change] = spread(args) as Parameters<typeof listener>;
      listener(change);
    };
    ipcRenderer.on(CHANNELS.runtime, wrapped);
    return () => ipcRenderer.removeListener(CHANNELS.runtime, wrapped);
  },
  getRendererProcessUsage: async () => {
    const memory = await process.getProcessMemoryInfo();
    const cpu = process.getCPUUsage();
    return { memory, cpu };
  },
};

contextBridge.exposeInMainWorld('electron', api);
