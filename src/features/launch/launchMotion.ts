const duration = 3200;
const landing = duration - 480;
const departure = landing - 480;
const mix = (a: number, b: number, amount: number) => a + (b - a) * amount;
const segment = (time: number, start: number, end: number) => Math.max(0, Math.min(1, (time - start) / (end - start)));
const smooth = (p: number) => p * p * (3 - 2 * p);
const move = (x: number, y: number) => `translate3d(${x}px, ${y}px, 0)`;

// The pen crosses the left stroke, turns around the apex, then descends the right stroke.
function penClip(progress: number) {
  const angle = 0.795;
  const radius = 61;
  const x = 132 - radius * Math.sin(angle);
  const y = 77 - radius * Math.cos(angle);
  if (progress < 0.51) {
    const p = progress / 0.51;
    return `M0 248V${mix(242, y, p)}H${mix(7, x, p)}L${77 + 55 * p} ${243 - 166 * p}V248Z`;
  }
  if (progress < 0.69) {
    const a = angle * ((progress - 0.51) / 0.09 - 1);
    return `M0 248V0H${132 + radius * Math.sin(a)}V${77 - radius * Math.cos(a)}L132 77V248Z`;
  }
  const p = (progress - 0.69) / 0.31;
  return `M0 248V0H${264 - x + 62 * p}V${y + 127 * p}L${132 + 22 * p} ${77 + 115 * p}L132 77V248Z`;
}

function foldedPage(lift: number) {
  return "M90 141.8H120C138 141.8 144 140 158 140L166 134L201 141L215 163C217.3 168.3 " +
    `${218.5 - lift * 0.2} ${173 - lift * 0.2} ${219.6 - lift * 0.26} ${177.5 - lift * 0.28}` +
    `Q${226 - lift * 0.26} ${202 - lift * 0.36} ${232 - lift * 0.75} ${226 - lift}` +
    `C${193 - lift * 0.33} ${194.5 - lift * 0.62} 179.5 ${180.8 - lift * 0.11} 155.5 180.8H74Z`;
}

function createDrawing(backdrop: HTMLElement, mark: SVGSVGElement) {
  const grid = backdrop.querySelector<SVGGElement>(".launch-grid")!;
  const cut = backdrop.querySelector<SVGRectElement>("#launch-draw rect")!;
  const area = backdrop.querySelector<SVGPathElement>(".launch-area")!;
  const focus = backdrop.querySelector<SVGGElement>(".launch-focus")!;
  const width = backdrop.clientWidth;
  const pen = mark.querySelector<SVGPathElement>("#launch-pen path")!;
  const ink = mark.querySelector<SVGPathElement>(".launch-ink")!;
  const edge = mark.querySelector<SVGPathElement>("#launch-fold path")!;
  const page = mark.querySelector<SVGPathElement>("#launch-page")!;
  const flatPage = page.getAttribute("d")!;
  const light = mark.querySelector<SVGLinearGradientElement>("#launch-light")!;
  const glint = mark.querySelector<SVGUseElement>(".launch-glint")!;
  let lastStroke = -1;
  let lastFold = -1;

  return (time: number) => {
    const p = segment(time, 25, 1950);
    grid.style.opacity = String(1 - 0.52 * (1 - segment(time, 0, 760)) ** 3);
    cut.setAttribute("width", String(mix(width * 0.08 - 5, width * 0.92 + 6, mix(p, smooth(p), 0.3))));
    area.style.opacity = String(smooth(segment(time, 1310, 1880)));
    focus.style.opacity = String(smooth(segment(time, 1390, 1690)));

    const stroke = segment(time, 471, 1360);
    if (stroke !== lastStroke) {
      lastStroke = stroke;
      const progress = mix(stroke, smooth(stroke), 0.46);
      if (progress === 1) ink.removeAttribute("clip-path");
      else pen.setAttribute("d", penClip(progress));
      ink.style.opacity = String(Math.min(1, progress * 20));
    }

    const fold = smooth(segment(time, 1130, 1680));
    if (fold === lastFold) return;
    lastFold = fold;
    const arc = Math.sin(Math.PI * fold);
    const x = 80 + 178 * fold;
    page.setAttribute("d", fold === 0 || fold === 1 ? flatPage : foldedPage(34 * arc));
    edge.setAttribute("d", `M0 0H${x + 36}L${x - 22} 256H0Z`);
    light.setAttribute("gradientTransform", `translate(${x} 159) rotate(13)`);
    glint.style.opacity = String(Math.min(1, arc * 1.4));
  };
}

export function playLaunch(workspace: HTMLElement, backdrop: HTMLElement, foreground: HTMLElement, finish: () => void) {
  const target = workspace.querySelector(".brand-mark")?.getBoundingClientRect();
  const title = workspace.querySelector(".brand-name");
  const mark = foreground.querySelector<SVGSVGElement>(".launch-mark")!;
  const source = foreground.querySelector<HTMLElement>(".launch-source")!;
  const word = foreground.querySelector<HTMLElement>(".launch-lettering")!;
  const caption = foreground.querySelector<HTMLElement>(".launch-caption")!;
  const chart = backdrop.querySelector<SVGSVGElement>(".launch-curve")!;
  const start = mark.getBoundingClientRect();
  if (!target?.width || !title || !start.width || !workspace.animate) {
    finish();
    return () => {};
  }

  // The loading shell and routed pages share the same responsive navigation geometry.
  const x = target.left + target.width / 2;
  const y = target.top + target.height / 2;
  const dx = x - (start.left + start.width / 2);
  const dy = y - (start.top + start.height / 2);
  const from = source.getBoundingClientRect();
  const to = title.getBoundingClientRect();
  const tx = to.left - from.left;
  const ty = to.top - from.top;
  const font = getComputedStyle(title);
  const sourceFont = getComputedStyle(source);
  const ratio = parseFloat(font.fontSize) / parseFloat(sourceFont.fontSize);
  const right = window.innerWidth - x;
  const bottom = window.innerHeight - y;
  const dock: KeyframeAnimationOptions = {
    delay: departure, duration: landing - departure, easing: "cubic-bezier(.45,0,.18,1)", fill: "forwards",
  };
  const reveal = workspace.animate([
    { clipPath: `inset(${y}px ${right}px ${bottom}px ${x}px round 28px)` },
    { clipPath: `inset(0 ${right * 0.6}px ${bottom * 0.6}px 0 round 18px)`, offset: 0.4 },
    { clipPath: "inset(0 round 0)" },
  ], { delay: landing, duration: duration - landing, easing: "cubic-bezier(.32,0,.16,1)", fill: "both" });
  const animations = [
    reveal,
    mark.animate([
      { transform: "translate3d(0,0,0) scale(1)" },
      { transform: `${move(dx, dy)} scale(${target.width / start.width})` },
    ], dock),
    word.animate([
      {
        transform: move(0, 0), fontSize: sourceFont.fontSize, fontWeight: sourceFont.fontWeight,
        letterSpacing: sourceFont.letterSpacing, lineHeight: `${from.height}px`, color: sourceFont.color,
      },
      {
        transform: move(tx, ty), fontSize: font.fontSize, fontWeight: font.fontWeight,
        letterSpacing: font.letterSpacing, lineHeight: `${to.height}px`, color: font.color,
      },
    ], dock),
    caption.animate([
      { transform: "translate3d(0,0,0) scale(1)" },
      { transform: `${move(tx, ty + (ratio - 1) * caption.offsetTop)} scale(${ratio})` },
    ], dock),
    caption.animate([{ opacity: 1 }, { opacity: 0 }], { delay: departure, duration: 165, easing: "ease-in-out", fill: "forwards" }),
    chart.animate([{ opacity: 1 }, { opacity: 0 }], { delay: departure + 40, duration: 510, easing: "ease-in-out", fill: "forwards" }),
  ];
  reveal.onfinish = finish;

  // Use the same document timeline for SVG drawing and the compositor's docking animations.
  const draw = createDrawing(backdrop, mark);
  let frame: number;
  function paint() {
    const time = Number(reveal.currentTime);
    draw(time);
    const name = smooth(segment(time, 1230, 1860));
    const stop = name * 160 - 30;
    word.style.opacity = String(Math.min(1, name * 2));
    word.style.maskImage = name === 1 ? "none" : `linear-gradient(90deg, black ${stop - 30}%, transparent ${stop + 30}%)`;
    word.style.transform = move(0, 4 * (1 - name));
    const subtitle = smooth(segment(time, 1480, 1960));
    caption.style.opacity = String(subtitle);
    caption.style.transform = move(0, 5 * (1 - subtitle));
    if (time < 1960) frame = requestAnimationFrame(paint);
  }
  paint();
  const timeout = window.setTimeout(finish, duration + 500);
  return () => {
    window.clearTimeout(timeout);
    cancelAnimationFrame(frame);
    for (const animation of animations) animation.cancel();
  };
}
