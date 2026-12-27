import type { RefObject } from "react";

// Decorative monthly series. The last three intervals are a dashed projection.
const levels = [0.788, 0.73, 0.748, 0.658, 0.687, 0.628, 0.657, 0.681, 0.58, 0.614, 0.553, 0.487];
const current = 8;

function MonthlyCurve() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const base = height * 0.861;
  const x = (i: number) => width * (0.08 + 0.84 * i / (levels.length - 1));
  const y = levels.map((level) => level * height);
  const slope = (i: number) => (y[Math.min(i + 1, y.length - 1)] - y[Math.max(0, i - 1)]) / 2;
  function curve(first: number, last: number) {
    let path = `M${x(first)} ${y[first]}`;
    for (let i = first; i < last; i++) {
      path += `C${x(i + 1 / 3)} ${y[i] + 0.3 * slope(i)} ${x(i + 2 / 3)} ${y[i + 1] - 0.3 * slope(i + 1)} ${x(i + 1)} ${y[i + 1]}`;
    }
    return path;
  }
  const past = curve(0, current);
  const columns = y.map((_, i) => `M${x(i)} ${0.095 * height}V${base}`).join("");
  const rows = Array.from({ length: 7 }, (_, i) =>
    `M${0.022 * width} ${base - (i + 1) * height * 0.097}H${0.978 * width}`,
  ).join("");

  return (
    <svg width="100%" height="100%" fill="none" className="launch-curve">
      <defs>
        <linearGradient id="launch-columns" x2="0" y2="1">
          <stop stopColor="#9ac9ef" stopOpacity=".008" />
          <stop offset=".4" stopColor="#9ac9ef" stopOpacity=".06" />
          <stop offset=".83" stopColor="#9ac9ef" stopOpacity=".14" />
          <stop offset="1" stopColor="#9ac9ef" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="launch-rows">
          <stop stopColor="#9ac9ef" stopOpacity=".01" />
          <stop offset=".13" stopColor="#9ac9ef" stopOpacity=".12" />
          <stop offset=".87" stopColor="#9ac9ef" stopOpacity=".12" />
          <stop offset="1" stopColor="#9ac9ef" stopOpacity=".01" />
        </linearGradient>
        <linearGradient id="launch-fill" x2="0" y2="1">
          <stop stopColor="#3ebfff" stopOpacity=".2" />
          <stop offset=".8" stopColor="#2e99ff" stopOpacity=".036" />
          <stop offset="1" stopColor="#248af7" stopOpacity="0" />
        </linearGradient>
        <clipPath id="launch-draw"><rect width="0" height="100%" /></clipPath>
      </defs>
      <g className="launch-grid">
        <path d={columns} stroke="url(#launch-columns)" strokeWidth=".8" />
        <path d={rows} stroke="url(#launch-rows)" strokeWidth=".65" />
      </g>
      <g clipPath="url(#launch-draw)">
        <path className="launch-area" d={`${past}V${base}H${x(0)}Z`} fill="url(#launch-fill)" />
        <path d={past} stroke="#299ddd" strokeWidth="6" opacity=".06" />
        <path d={past} stroke="#76dafa" strokeWidth="1.6" opacity=".94" />
        <path d={curve(current, y.length - 1)} stroke="#a2daee" strokeWidth="1.25" strokeDasharray="3 5" strokeLinecap="round" opacity=".82" />
        {y.map((cy, i) => i !== current && (
          <circle key={i} cx={x(i)} cy={cy} r="2.8" fill="#0b2239" strokeWidth="1.15"
            stroke={i < current ? "#76dafa" : "#a2daee"} opacity={i < current ? 0.92 : 0.78} />
        ))}
        <g className="launch-focus" transform={`translate(${x(current)} ${y[current]})`}>
          <circle r="11" fill="#76dafa" opacity=".092" />
          <circle r="6.8" stroke="#76dafa" opacity=".29" />
          <circle r="3.25" fill="#c8f4ff" stroke="#76dafa" />
        </g>
      </g>
    </svg>
  );
}

function LaunchMark() {
  return (
    <svg className="launch-mark" viewBox="0 0 256 256">
      <defs>
        <clipPath id="launch-pen"><path /></clipPath>
        <clipPath id="launch-fold"><path /></clipPath>
        <linearGradient id="launch-light" gradientUnits="userSpaceOnUse" x1="-49" x2="0" y1="0" y2="0">
          <stop stopColor="#fff" stopOpacity="0" />
          <stop offset=".72" stopColor="#e4fcff" stopOpacity=".78" />
          <stop offset="1" stopColor="#47badd" stopOpacity=".76" />
        </linearGradient>
        <path id="launch-page" d="M90 141.8H120C138 141.8 144 140 158 140L166 134L201 141L215 163C217.3 168.3 218.5 173 219.6 177.5L232 226C193 194.5 179.5 180.8 155.5 180.8H74Z" />
      </defs>
      <g clipPath="url(#launch-fold)">
        <use href="#launch-page" fill="#72d5f8" />
        <use href="#launch-page" className="launch-glint" fill="url(#launch-light)" />
      </g>
      <path className="launch-ink" clipPath="url(#launch-pen)" fill="#f8fafc"
        d="M31.5 226C25.2 226 22.7 221.9 25 216.5L101 39.5Q105 30 115.5 30H148Q158 30 162 39.5L215 163C203.8 146.8 185 140 158 140L132 77L72 221Q69.9 226 64.5 226Z" />
    </svg>
  );
}

type ArtworkProps = {
  backdrop: RefObject<HTMLDivElement | null>;
  foreground: RefObject<HTMLDivElement | null>;
  onSkip: () => void;
};

export function LaunchArtwork({ backdrop, foreground, onSkip }: ArtworkProps) {
  return (
    <>
      <div className="launch-backdrop" ref={backdrop} aria-hidden="true">
        <MonthlyCurve />
      </div>
      <div className="launch-foreground" ref={foreground} aria-hidden="true" onClick={onSkip}>
        <div className="window-drag-region" data-tauri-drag-region />
        <div className="launch-signature">
          <LaunchMark />
          <div className="launch-type">
            <div className="launch-word">
              <span className="launch-source">Aplena</span>
              <span className="launch-lettering">Aplena</span>
            </div>
            <div className="launch-caption">PERSONAL FINANCE</div>
          </div>
        </div>
      </div>
    </>
  );
}
