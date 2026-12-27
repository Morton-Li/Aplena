import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LaunchArtwork } from "./LaunchArtwork";
import { playLaunch } from "./launchMotion";

const FinishLaunch = createContext<(() => void) | null>(null);
const reducedMotion = "(prefers-reduced-motion: reduce)";

// Startup failures and required upgrades must be actionable before the next paint.
export function DismissLaunch() {
  const finish = useContext(FinishLaunch);
  useLayoutEffect(() => { finish?.(); }, [finish]);
  return null;
}

export function LaunchFrame({ children }: { children: ReactNode }) {
  const [playing, setPlaying] = useState(() =>
    !document.hidden && typeof window.matchMedia === "function" && !window.matchMedia(reducedMotion).matches,
  );
  const finish = useCallback(() => setPlaying(false), []);
  const workspace = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const foreground = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!playing || !workspace.current || !backdrop.current || !foreground.current) return;
    const motion = window.matchMedia(reducedMotion);
    let stop: () => void;
    try {
      stop = playLaunch(workspace.current, backdrop.current, foreground.current, finish);
    } catch {
      // A WebView that rejects a keyframe must never leave the ledger clipped or inert.
      workspace.current.getAnimations?.().forEach((animation) => animation.cancel());
      queueMicrotask(finish);
      return;
    }
    motion.addEventListener("change", finish);
    window.addEventListener("resize", finish);
    window.addEventListener("keydown", finish);
    document.addEventListener("visibilitychange", finish);

    return () => {
      stop();
      motion.removeEventListener("change", finish);
      window.removeEventListener("resize", finish);
      window.removeEventListener("keydown", finish);
      document.removeEventListener("visibilitychange", finish);
    };
  }, [playing, finish]);

  return (
    <FinishLaunch.Provider value={finish}>
      <div className={playing ? "launch-workspace" : undefined} ref={workspace} inert={playing}>
        {children}
      </div>
      {playing && (
        <LaunchArtwork backdrop={backdrop} foreground={foreground} onSkip={finish} />
      )}
    </FinishLaunch.Provider>
  );
}
