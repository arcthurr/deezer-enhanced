import { WebContentsView } from 'electron';

const POLL_MS = 100;
const TIMEOUT_MS = 12000;

// Returns how far along the page is, 0..1 (1 = Deezer has rendered its content).
const PROGRESS_CHECK = `(() => {
  if (document.readyState === 'loading') return 0.05;
  let done = document.readyState === 'complete' ? 0.3 : 0.15;
  const el = document.querySelector('.naboo, #page_content, [data-testid="miniplayer_container"]');
  if (!el || el.getBoundingClientRect().height < 50) return done;
  done += 0.3;
  const imgs = Array.from(document.images).filter(
    (img) => img.getBoundingClientRect().top < window.innerHeight
  );
  const loaded = imgs.filter((img) => img.complete).length;
  done += 0.4 * (imgs.length ? loaded / imgs.length : 1);
  return done >= 0.999 ? 1 : done;
})()`;

/**
 * Resolves once the Deezer page has actually rendered its content (not only fired
 * did-finish-load, which happens while the SPA is still blank), or after a timeout.
 * `onProgress` receives 0..1 while waiting.
 */
export const waitForDeezerReady = (
  view: WebContentsView,
  onProgress: (progress: number) => void
): Promise<void> =>
  new Promise((resolve) => {
    const started = Date.now();

    const poll = async () => {
      if (view.webContents.isDestroyed()) {
        resolve();
        return;
      }

      let progress = 0;
      try {
        progress = Number(
          await view.webContents.executeJavaScript(PROGRESS_CHECK)
        );
      } catch {
        progress = 0;
      }
      onProgress(progress);

      if (progress >= 1 || Date.now() - started > TIMEOUT_MS) {
        resolve();
        return;
      }
      setTimeout(poll, POLL_MS);
    };

    poll();
  });
