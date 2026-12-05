import { WebContentsView } from 'electron';

const POLL_MS = 100;
const TIMEOUT_MS = 12000;
// Gives the compositor a moment to paint the finished page before the splash goes.
const PAINT_DELAY_MS = 250;

const READY_CHECK = `(() => {
  if (document.readyState !== 'complete') return false;
  const el = document.querySelector('.naboo, #page_content, [data-testid="miniplayer_container"]');
  if (!el || el.getBoundingClientRect().height < 50) return false;
  const imgs = Array.from(document.images).filter(
    (img) => img.getBoundingClientRect().top < window.innerHeight
  );
  return imgs.every((img) => img.complete);
})()`;

/**
 * Resolves once the Deezer page has actually rendered its content (not only fired
 * did-finish-load, which happens while the SPA is still blank), or after a timeout.
 */
export const waitForDeezerReady = (view: WebContentsView): Promise<void> =>
  new Promise((resolve) => {
    const started = Date.now();

    const poll = async () => {
      if (view.webContents.isDestroyed()) {
        resolve();
        return;
      }

      let ready = false;
      try {
        ready =
          (await view.webContents.executeJavaScript(READY_CHECK)) === true;
      } catch {
        ready = false;
      }

      if (ready || Date.now() - started > TIMEOUT_MS) {
        setTimeout(resolve, PAINT_DELAY_MS);
        return;
      }
      setTimeout(poll, POLL_MS);
    };

    poll();
  });
