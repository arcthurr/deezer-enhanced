import { app, BaseWindow, WebContentsView } from 'electron';

// Safe mode: no GPU and an opaque window, so something is always visible.
const SAFE_MODE_FLAG = '--disable-gpu-fallback';

const CHECK_MS = 1000;
const CHECKS = 30;
const BLANK_LIMIT = 3;
const CRASH_LIMIT = 2;
const CRASH_WINDOW_MS = 60000;

export const isSafeMode = () => process.argv.includes(SAFE_MODE_FLAG);

const baseArgs = () =>
  process.argv.slice(1).filter((arg) => arg !== SAFE_MODE_FLAG);

/** Restart normally: safe mode is not carried over, the GPU gets a new chance. */
export const relaunchApp = () => {
  app.relaunch({ args: baseArgs() });
  app.exit(0);
};

const enterSafeMode = (reason: string) => {
  if (isSafeMode()) return;
  // eslint-disable-next-line no-console
  console.warn(`${reason}: restarting without GPU and window transparency`);
  app.relaunch({ args: baseArgs().concat(SAFE_MODE_FLAG) });
  app.exit(0);
};

/** Call before the app is ready. */
export const initializeGpuFallback = () => {
  if (isSafeMode()) app.disableHardwareAcceleration();

  app.on('child-process-gone', (_event, { type, reason }) => {
    if (type === 'GPU' && reason !== 'clean-exit') {
      enterSafeMode(`GPU process gone (${reason})`);
    }
  });
};

/** A crashed page leaves its view empty: reload it, or use safe mode if it keeps crashing. */
export const recoverFromCrashes = (view: WebContentsView) => {
  let crashes: number[] = [];

  view.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit') return;

    const now = Date.now();
    crashes = crashes.filter((time) => now - time < CRASH_WINDOW_MS);
    crashes.push(now);

    if (crashes.length <= CRASH_LIMIT) {
      // Reloading from inside the event itself is not safe.
      setTimeout(() => {
        if (!view.webContents.isDestroyed()) view.webContents.reload();
      }, 500);
    } else {
      enterSafeMode(`Page keeps crashing (${reason})`);
    }
  });
};

const isBlank = async (view: WebContentsView) => {
  try {
    const image = await view.webContents.capturePage();
    if (image.isEmpty()) return true;
    // BGRA: blank means that every pixel is fully transparent.
    const pixels = image.toBitmap();
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] !== 0) return false;
    }
    return true;
  } catch {
    return false; // could not tell
  }
};

/**
 * A broken driver can draw nothing without the GPU process ever crashing, which
 * leaves a see-through window completely empty. Watch the first moments after start.
 */
export const watchForBlankWindow = (window: BaseWindow) => {
  if (isSafeMode()) return;
  let checks = 0;
  let blanks = 0;

  const check = async () => {
    if (window.isDestroyed()) return;

    const top = window.contentView.children
      .filter((child) => child instanceof WebContentsView)
      .filter((child) => child.getVisible())
      .pop();

    // Unfocused, hidden or loading pages may be empty for good reasons.
    if (top && window.isFocused() && !top.webContents.isLoading()) {
      checks += 1;
      blanks = (await isBlank(top)) ? blanks + 1 : 0;
      if (blanks >= BLANK_LIMIT) {
        enterSafeMode('Nothing is drawn in the window');
        return;
      }
    }

    if (checks < CHECKS) setTimeout(check, CHECK_MS);
  };

  setTimeout(check, CHECK_MS);
};
