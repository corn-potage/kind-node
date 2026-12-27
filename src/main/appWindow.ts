import type { BrowserWindow } from 'electron';

/**
 * The app window, its menu and a way to open it. main.ts registers them,
 * so other modules can reach the window without importing main.ts.
 */
type AppMenu = { buildMenu(): unknown };

let mainWindow: BrowserWindow | null = null;
let menuBuilder: AppMenu | null = null;
let openWindow: (() => Promise<unknown>) | undefined;

export const getMainWindow = () => mainWindow;
export const setMainWindow = (window: BrowserWindow | null) => {
  mainWindow = window;
};

export const getMenuBuilder = () => menuBuilder;
export const setMenuBuilder = (menu: AppMenu | null) => {
  menuBuilder = menu;
};

export const setWindowOpener = (open: () => Promise<unknown>) => {
  openWindow = open;
};
/** Opens the app window the way main.ts creates it. */
export const createWindow = () => openWindow?.();
