import { app, BaseWindow, session, shell, WebContentsView } from 'electron';
import path from 'path';
import fs from 'fs';
import { createHistoryHandles } from './main/history';
import {
  getSettings,
  initializeSettings,
  wantsTransparentWindow,
} from './main/settings';
import { initializeApp } from './main/app';
import { setLayoutState } from './main/layout';
import { loadBounds } from './main/bounds/load';
import { saveBounds } from './main/bounds/save';
import { initializePlayer } from './main/mpris';
import { initializeThemeSwitcher } from './main/theme_switcher';
import { createKeyboardHandles } from './main/keyboard';
import { DEEZER_URL } from './main/utils/urls';
import { waitForDeezerReady } from './main/ready';
import { SPLASH_HIDE, SPLASH_PROGRESS } from './common/channels/splash';
import { generateMenu } from './main/menu';
import { initializeZoom, onDimensionsChange } from './main/zoom';
import { DEFAULT_HEIGHT, DEFAULT_WIDTH } from './main/utils/size';
import {
  createLoginHandles,
  handleLoginProtocol,
  isLoggedIn,
  isValidArlCookie,
} from './main/login';
import { LOGIN_ON_LOGIN, LOGIN_ON_LOGOUT } from './common/channels/login';
import { DEEZER_LOGIN_PROTOCOL, DEEZER_LOGIN_URL } from './main/utils/login';
import {
  initializeBetterDeezer,
  injectBetterDeezer,
} from './main/better_deezer';

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const isHttpsUrl = (url: string) => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

const isTrustedDeezerUrl = (url: string) => {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === 'https:' &&
      (hostname === 'deezer.com' || hostname.endsWith('.deezer.com'))
    );
  } catch {
    return false;
  }
};

// The app's own renderer: dev server URL or a local file.
const isAppUrl = (url: string) =>
  url.startsWith('file://') ||
  (!!MAIN_WINDOW_VITE_DEV_SERVER_URL &&
    url.startsWith(MAIN_WINDOW_VITE_DEV_SERVER_URL));

// Dark background so the window never flashes white/black while loading.
const BACKGROUND_COLOR = '#121216';

const SPLASH_FADE_MS = 500; // keep in sync with Splash.tsx

const gotTheLock = app.requestSingleInstanceLock();

if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(DEEZER_LOGIN_PROTOCOL, process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  }
} else {
  app.setAsDefaultProtocolClient(DEEZER_LOGIN_PROTOCOL);
}

if (!gotTheLock) {
  app.quit();
} else {
  // AudioServiceOutOfProcess is a workaround for github.com/electron/electron/issues/27581 and can be removed once upstream merges a fix
  app.commandLine.appendSwitch(
    'disable-features',
    'AudioServiceOutOfProcess,MediaSessionService,CalculateNativeWinOcclusion'
  );
  // Smoother rendering: rasterize on the GPU. The GPU
  // fallback below still turns everything off if the driver misbehaves.
  app.commandLine.appendSwitch('enable-gpu-rasterization');

  // If the GPU process keeps crashing (black screen), relaunch once without GPU.
  const GPU_FALLBACK_FLAG = '--disable-gpu-fallback';
  if (process.argv.includes(GPU_FALLBACK_FLAG)) {
    app.disableHardwareAcceleration();
  }
  app.on('child-process-gone', (_event, details) => {
    if (
      details.type === 'GPU' &&
      details.reason !== 'clean-exit' &&
      !process.argv.includes(GPU_FALLBACK_FLAG)
    ) {
      app.relaunch({ args: process.argv.slice(1).concat(GPU_FALLBACK_FLAG) });
      app.exit(0);
    }
  });

  const createWindow = () => {
    session.defaultSession.setUserAgent(USER_AGENT);

    // Only the Deezer API needs the CORS header; other origins keep their own policy.
    session.defaultSession.webRequest.onHeadersReceived(
      { urls: ['https://api.deezer.com/*'] },
      (details, callback) => {
        if (
          details.responseHeaders === undefined ||
          (details.responseHeaders['Access-Control-Allow-Origin'] ===
            undefined &&
            details.responseHeaders['access-control-allow-origin'] ===
              undefined)
        ) {
          callback({
            responseHeaders: {
              ...details.responseHeaders,
              'Access-Control-Allow-Origin': ['*'],
            },
          });
        } else {
          callback(details);
        }
      }
    );

    // Better Deezer's see-through mode: the window has to be created transparent.
    const transparent = wantsTransparentWindow();

    const mainWindow = new BaseWindow({
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      autoHideMenuBar: true,
      show: false,
      ...(transparent
        ? { transparent: true, backgroundColor: '#00000000' }
        : { backgroundColor: BACKGROUND_COLOR }),
      icon: path.join(
        app.isPackaged ? process.resourcesPath : '.',
        'assets',
        'icon.png'
      ),
    });

    mainWindow.removeMenu();

    const mainView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      mainView.webContents.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    } else {
      mainView.webContents.loadFile(
        path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`)
      );
    }

    mainView.setBounds({
      x: 0,
      y: 0,
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    });

    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload_view.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    view.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpsUrl(url)) shell.openExternal(url);
      return { action: 'deny' };
    });

    // Keep both views on their intended origins; send everything else to the browser.
    mainView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainView.webContents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    view.webContents.on('will-navigate', (event, url) => {
      if (!isTrustedDeezerUrl(url)) {
        event.preventDefault();
        if (isHttpsUrl(url)) shell.openExternal(url);
      }
    });

    // Deny all permission requests (camera, mic, geolocation...) except what a
    // music player needs.
    session.defaultSession.setPermissionRequestHandler(
      (_wc, permission, callback) =>
        callback(['media', 'fullscreen', 'notifications'].includes(permission))
    );

    view.setBackgroundColor(transparent ? '#00000000' : BACKGROUND_COLOR);
    // Transparent while the splash is up, so it can fade out and reveal the Deezer
    // page behind it without a flash. Restored once the splash is gone.
    mainView.setBackgroundColor('#00000000');
    const restoreMainBackground = () =>
      mainView.setBackgroundColor(transparent ? '#00000000' : BACKGROUND_COLOR);

    const onLayout = () => onDimensionsChange(mainWindow, mainView, view);

    initializeSettings(mainWindow, mainView, view, onLayout).then(() =>
      loadBounds(mainWindow, mainView, view)
    );
    initializeApp({ transparent });
    initializePlayer(mainView, view);
    initializeThemeSwitcher(mainView, view);
    initializeZoom(mainWindow, mainView, view);
    initializeBetterDeezer(mainWindow, view);
    createHistoryHandles(view);
    createKeyboardHandles(view);
    createLoginHandles(view);

    mainView.webContents.on('context-menu', (_, properties) => {
      generateMenu(mainWindow, mainView, mainView, view, properties).popup({
        x: properties.x,
        y: properties.y,
      });
    });

    view.webContents.once('did-finish-load', () => {
      view.webContents.on('context-menu', (_, properties) => {
        generateMenu(mainWindow, view, mainView, view, properties).popup({
          x: properties.x,
          y: properties.y,
        });
      });
    });

    let firstLoadDone = false;

    view.webContents.on('did-finish-load', async () => {
      fs.readFile(path.join(__dirname, '../build/view.js'), (err, data) => {
        if (err === null) {
          view.webContents.executeJavaScript(data.toString());
        }
      });

      injectBetterDeezer(view);

      if (await isLoggedIn(view)) {
        if (!firstLoadDone) {
          // Let Deezer render behind the splash (the app's own view, on top) and
          // only reveal it once the page is really ready.
          firstLoadDone = true;
          setLayoutState({ loggedIn: false, overlayOpen: false });
          mainWindow.contentView.addChildView(view);
          mainWindow.contentView.addChildView(mainView);
          onLayout();
          await waitForDeezerReady(view, (progress) =>
            // Page loading is the last 80% of the bar; the first 20% is app start.
            mainView.webContents.send(SPLASH_PROGRESS, 0.2 + 0.8 * progress)
          );
          if (mainWindow.isDestroyed()) return;
          // Let the bar reach 100%, then fade the splash out over the ready page.
          await new Promise((resolve) => {
            setTimeout(resolve, 350);
          });
          mainView.webContents.send(SPLASH_HIDE);
          await new Promise((resolve) => {
            setTimeout(resolve, SPLASH_FADE_MS + 50);
          });
          if (mainWindow.isDestroyed()) return;
        }
        setLayoutState({ loggedIn: true, overlayOpen: false });
        mainView.webContents.send(LOGIN_ON_LOGIN);
        mainWindow.contentView.addChildView(view);
        restoreMainBackground();
      } else {
        restoreMainBackground();
        setLayoutState({ loggedIn: false });
        mainWindow.contentView.removeChildView(view);
        mainView.webContents.send(LOGIN_ON_LOGOUT);
      }
      onLayout();
    });

    // We listen to cookie addition and filter for the addition of session specific
    // cookie, so we can redirect, after redirect this is handled through did-finish-load
    view.webContents.session.cookies.on(
      'changed',
      (event, cookie, cause, removed) => {
        if (!isValidArlCookie(cookie)) return;

        if (!removed) {
          view.webContents.loadURL(DEEZER_LOGIN_URL);
        }
      }
    );

    mainWindow.contentView.addChildView(mainView);

    mainWindow.on('resize', () =>
      onDimensionsChange(mainWindow, mainView, view)
    );

    mainWindow.on('close', (e) => {
      if (getSettings().closeToTray && getSettings().enableTray) {
        e.preventDefault();
        mainWindow.hide();
        return false;
      }

      saveBounds(mainWindow, view);
      return true;
    });

    app.on('second-instance', (event, argv) => {
      handleLoginProtocol(view, argv);
    });

    view.webContents.loadURL(DEEZER_URL);
  };

  app.on('ready', createWindow);

  app.on('second-instance', () => {
    if (BaseWindow.getAllWindows().length > 0) {
      const window = BaseWindow.getAllWindows()[0];
      if (window.isMinimized() || !window.isVisible()) {
        window.show();
        return;
      }

      window.focus();
    }
  });

  app.on('browser-window-created', (_, window) => {
    window.setMenuBarVisibility(false);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
