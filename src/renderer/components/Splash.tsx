import { useEffect, useRef, useState } from 'react';
import logo from '../assets/deezer.png';

const FADE_MS = 500; // keep in sync with SPLASH_FADE_MS in main.ts
const CREEP_LIMIT = 0.18; // how far the bar creeps on its own before real progress

// Shown while Deezer is still loading, instead of a blank screen.
function Splash(): React.JSX.Element {
  const [shown, setShown] = useState(0); // 0..1, eased
  const [hiding, setHiding] = useState(false);
  const target = useRef(0);

  useEffect(() => {
    document.documentElement.classList.add('splash-active');
    return () => document.documentElement.classList.remove('splash-active');
  }, []);

  useEffect(() => {
    window.renderer.splashAPI.onProgress((progress) => {
      target.current = Math.max(target.current, progress);
    });
    window.renderer.splashAPI.onHide(() => setHiding(true));
  }, []);

  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    let value = 0;

    const tick = (now: number) => {
      const dt = Math.min(now - last, 50);
      last = now;
      // Before real progress arrives, creep slowly so the bar never looks stuck.
      if (target.current < CREEP_LIMIT) {
        target.current = Math.min(CREEP_LIMIT, target.current + dt * 0.00008);
      }
      value += (target.current - value) * Math.min(1, dt * 0.008);
      if (target.current >= 1 && 1 - value < 0.002) value = 1;
      setShown(value);
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const percent = Math.round(shown * 100);

  return (
    <div
      className="fixed inset-0 flex flex-col items-center justify-center gap-10 bg-[#121216]"
      style={{
        opacity: hiding ? 0 : 1,
        transition: `opacity ${FADE_MS}ms ease-out`,
      }}
    >
      <img src={logo} alt="Deezer" className="splash-logo h-32 w-32" />
      <div className="relative h-5 w-64 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-[#a238ff]"
          style={{ width: `${percent}%` }}
        />
        <span className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-white drop-shadow">
          {percent}%
        </span>
      </div>
    </div>
  );
}

export default Splash;
