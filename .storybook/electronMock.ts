// Storybook runs in a plain browser, so the `window.electron` API that the
// Electron preload script provides doesn't exist. This stand-in answers every
// call with a resolved promise so components that talk to the main process
// can still render. Add an entry to `responses` when a story needs real data.

const responses: Record<string, unknown> = {
  getNodesDefaultStorageLocation: {
    folderPath: '/home/user/KindNode/nodes',
    freeStorageGBs: 1500,
  },
  getSettings: {
    appThemeSetting: 'light',
    osIsDarkMode: false,
    osPlatform: 'darwin',
  },
  getNotifications: [],
  getNodes: [],
};

const noop = () => {};

const ipcRenderer = {
  on: () => noop,
  once: noop,
  removeListener: noop,
  removeAllListeners: noop,
};

const electronMock = new Proxy(
  { ipcRenderer },
  {
    get(target, prop) {
      if (prop in target) {
        return target[prop as keyof typeof target];
      }
      if (typeof prop !== 'string') {
        return undefined;
      }
      return async () => responses[prop];
    },
  },
);

// Assign only when missing, so this never replaces a real preload API.
if (!(window as any).electron) {
  (window as any).electron = electronMock;
}
