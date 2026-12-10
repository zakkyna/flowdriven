import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, ipcMain, Notification, nativeTheme, shell } from "electron";
import { type Appearance, createAppearance } from "./appearance";
import languages from "./languages.json";
import { electronNoticeHandler, noticeWord, openNoticeTarget } from "./notifier";
import { startRunnerBridge } from "./runner-bridge";
import type { IpcLike } from "./runner-ipc";
import { APP_ORIGIN } from "./security";
import {
  createMainWindow,
  lockDownSession,
  registerAppScheme,
  registerWebContentsSecurity,
  serveApp,
  stayAliveWhenAllWindowsClosed,
} from "./window";
import { createOpenLink, registerWindowApi } from "./window-api";

export type MainWindowLike = {
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
  isDestroyed(): boolean;
  setBackgroundColor(color: string): void;
};

export type MainAppLike = {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  whenReady(): Promise<void>;
  on(event: "second-instance", listener: () => void): unknown;
  on(event: "before-quit", listener: (event: { preventDefault(): void }) => void): unknown;
  on(event: "activate", listener: () => void): unknown;
  on(event: "window-all-closed", listener: () => void): unknown;
};

export type StartMainDeps = {
  app: MainAppLike;
  BrowserWindow: {
    getAllWindows(): MainWindowLike[];
  };
  nativeTheme: {
    themeSource: "light" | "system" | "dark";
  };
  appearance: Pick<Appearance, "load" | "set" | "track">;
  createWindow: (options?: { hash?: string }) => MainWindowLike;
  startBridge: () => { stop(): Promise<void> };
  ipc?: IpcLike;
  openLink?: (url: string) => Promise<{ opened: boolean }> | { opened: boolean };
  onReady?: () => void;
  platform?: NodeJS.Platform;
};

export function registerAppLifecycle(deps: {
  app: Pick<MainAppLike, "on" | "quit">;
  windows: { list(): Pick<MainWindowLike, "isMinimized" | "restore" | "focus">[]; create(): void };
  link: { stop(): Promise<void> };
  platform?: NodeJS.Platform;
}): void {
  let stopping = false;
  deps.app.on("second-instance", () => {
    const window = deps.windows.list()[0];
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  deps.app.on("window-all-closed", () => {
    if (!stayAliveWhenAllWindowsClosed(deps.platform ?? process.platform)) deps.app.quit();
  });
  deps.app.on("activate", () => {
    if (deps.windows.list().length === 0) deps.windows.create();
  });
  deps.app.on("before-quit", (event) => {
    if (stopping) return;
    stopping = true;
    event.preventDefault();
    void deps.link.stop().then(() => deps.app.quit());
  });
}

export function startMain(deps: StartMainDeps): Promise<void> {
  if (!deps.app.requestSingleInstanceLock()) {
    deps.app.quit();
    return Promise.resolve();
  }

  return deps.app.whenReady().then(() => {
    deps.onReady?.();
    const { colorMode } = deps.appearance.load();
    if (deps.nativeTheme.themeSource !== colorMode) {
      deps.nativeTheme.themeSource = colorMode;
    }
    const bridge = deps.startBridge();
    const openWindow = (options?: { hash?: string }) => {
      const window = deps.createWindow(options);
      deps.appearance.track(window);
      return window;
    };
    registerAppLifecycle({
      app: deps.app,
      windows: { list: () => deps.BrowserWindow.getAllWindows(), create: openWindow },
      link: bridge,
      platform: deps.platform,
    });
    if (deps.ipc) {
      registerWindowApi({
        ipc: deps.ipc,
        appearance: deps.appearance,
        openLink: deps.openLink ?? (async () => ({ opened: false })),
        quit: () => deps.app.quit(),
        platform: deps.platform,
      });
    }
    openWindow();
  });
}

if (typeof process.versions.electron === "string") {
  registerAppScheme();
  registerWebContentsSecurity();
  const preloadPath = path.join(__dirname, "preload.js");
  const appearance = createAppearance({
    fs: { readFileSync, mkdir, writeFile, rename, rm },
    nativeTheme,
    userDataDir: app.getPath("userData"),
  });
  void startMain({
    app,
    BrowserWindow,
    nativeTheme,
    appearance,
    ipc: ipcMain,
    openLink: createOpenLink(shell),
    createWindow: (options) =>
      createMainWindow({ preloadPath, show: true, runner: true, hash: options?.hash }),
    onReady: () => {
      lockDownSession();
      serveApp(path.join(__dirname, "../dist"));
    },
    startBridge: () => {
      const onNotice = electronNoticeHandler({
        Notification,
        words: noticeWord,
        windows: () => BrowserWindow.getAllWindows(),
        open: (hash) =>
          openNoticeTarget(hash, {
            windows: () => BrowserWindow.getAllWindows(),
            createWindow: (route) => {
              const created = createMainWindow({ preloadPath, show: true, runner: true, hash: route });
              appearance.track(created);
            },
            origin: APP_ORIGIN,
          }),
      });
      return startRunnerBridge({
        ipc: ipcMain,
        languages,
        onNotice,
        onNoticeClear: onNotice.clear,
        spawn: (command, args, options) => spawn(command, args, options),
        env: process.env,
        appData: app.getPath("appData"),
        dirname: __dirname,
        windows: () => BrowserWindow.getAllWindows(),
      });
    },
  });
}
