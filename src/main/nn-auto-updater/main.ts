import { type AutoUpdater, autoUpdater as _autoUpdater } from 'electron';
import { TypedEmitter } from 'tiny-typed-emitter';

import { isLinux } from '../platform';

import * as githubReleases from './githubReleases';
import type { AppUpdaterEvents } from './types';

let numTimeCalledConstructor = 0;

export class nnAutoUpdater
  extends TypedEmitter<AppUpdaterEvents>
  implements AutoUpdater
{
  private readonly nativeUpdater: AutoUpdater = _autoUpdater;

  constructor() {
    console.log('nnAutoUpdater constructor');
    numTimeCalledConstructor++;
    if (numTimeCalledConstructor > 1) {
      throw new Error('nnAutoUpdater constructor called more than once!');
    }
    super();
    if (!isLinux()) {
      const native: NodeJS.EventEmitter = this.nativeUpdater;
      for (const name of [
        'error',
        'checking-for-update',
        'update-available',
        'update-not-available',
        'update-downloaded',
      ] as const) {
        native.on(name, (...args: unknown[]) =>
          this.emitCallback(name, ...args),
        );
      }
    }
  }

  emitCallback(e: any, ...args: any[]): void {
    console.log('emitCallback e = ', e);
    (this.emit as (event: string, ...args: any[]) => boolean).call(
      this,
      e,
      ...args,
    );
  }

  checkForUpdates(): void {
    // custom logic for linux as the native autoUpdater does not support linux
    console.log('nnAutoUpdater checkForUpdates called');
    if (isLinux()) {
      console.log('nnAutoUpdater checkForUpdates in linux!');
      this.emit('checking-for-update');
      githubReleases.checkForUpdates(this.emitCallback.bind(this));
    } else {
      this.nativeUpdater.checkForUpdates();
    }
  }
  getFeedURL(): string {
    console.log('nnAutoUpdater getFeedURL called');
    if (isLinux()) {
      console.log('nnAutoUpdater getFeedURL in linux!');
      throw new Error('Method not implemented.');
      // biome-ignore lint/style/noUselessElse: <explanation>
    } else {
      return this.nativeUpdater.getFeedURL();
    }
  }
  async quitAndInstall(): Promise<void> {
    console.log('nnAutoUpdater quitAndInstall called');
    if (isLinux()) {
      console.log('nnAutoUpdater quitAndInstall in linux!');
      await githubReleases.quitAndInstall();
    } else {
      this.nativeUpdater.quitAndInstall();
    }
  }
  setFeedURL(options: Electron.FeedURLOptions): void {
    console.log('nnAutoUpdater setFeedURL called');
    if (isLinux()) {
      console.log('nnAutoUpdater setFeedURL in linux!');
    } else {
      try {
        this.nativeUpdater.setFeedURL(options);
      } catch (e) {
        console.error('Error in setFeedURL: ', e);
      }
    }
  }
}

export const autoUpdater = new nnAutoUpdater();
