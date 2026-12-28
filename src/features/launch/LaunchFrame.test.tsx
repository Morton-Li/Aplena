import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installHarness, invokeMock, listenMock } from "../../test/appHarness";
import { App } from "../../App";
import markSource from "../../assets/aplena-mark.svg?raw";
import { LaunchFrame } from "./LaunchFrame";

const motion = Object.assign(new EventTarget(), { matches: false });
const originalAnimate = Element.prototype.animate;
const animate = vi.fn(function (this: Element, _frames: Keyframe[], options: KeyframeAnimationOptions) {
  return { element: this, options, currentTime: 0, onfinish: null as (() => void) | null, cancel: vi.fn() };
});

beforeEach(() => {
  motion.matches = false;
  vi.stubGlobal("matchMedia", () => motion);
  // jsdom has neither a layout engine nor a Web Animations timeline.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(".brand-mark")) return new DOMRect(24, 54, 38, 38);
    if (this.matches(".launch-mark")) return new DOMRect(400, 240, 130, 130);
    return new DOMRect(0, 0, 100, 24);
  });
  animate.mockClear();
  Element.prototype.animate = animate as unknown as Element["animate"];
  invokeMock.mockReset();
  listenMock.mockResolvedValue(() => undefined);
  window.location.hash = "#/dashboard";
});

afterEach(() => {
  if (originalAnimate) Element.prototype.animate = originalAnimate;
  else Reflect.deleteProperty(Element.prototype, "animate");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("loads the dashboard during one 3.2 s launch and reveals the same mounted page", async () => {
  installHarness();
  const { container } = render(<StrictMode><App /></StrictMode>);
  // Give the lazy route the launch window and ignore the artwork's per-frame mutations.
  const workspace = container.querySelector<HTMLElement>(".launch-workspace")!;
  const dashboard = await within(workspace).findByText("2026 年 8 月", { selector: "h1" }, { timeout: 3_200 });
  expect(dashboard.closest("[inert]")).toBe(workspace);
  expect(container.querySelector(".launch-curve text")).toBeNull();
  const running = animate.mock.results.map(({ value }) => value).filter((animation) => !animation.cancel.mock.calls.length);
  const reveal = running.find((animation) => animation.element === workspace);
  const dock = running.find((animation) => animation.element.matches(".launch-mark"));
  expect(dock.options).toMatchObject({ delay: 2240, duration: 480 });
  expect(reveal.options).toMatchObject({ delay: 2720, duration: 480 });
  const paths = new DOMParser().parseFromString(markSource, "image/svg+xml").querySelectorAll("path");
  expect(container.querySelector("#launch-page")).toHaveAttribute("d", paths[0].getAttribute("d"));
  expect(container.querySelector(".launch-ink")).toHaveAttribute("d", paths[1].getAttribute("d"));
  act(() => reveal.onfinish());
  expect(screen.getByRole("heading", { name: "2026 年 8 月" })).toBe(dashboard);
  expect(dashboard.closest("[inert]")).toBeNull();
  expect(container.querySelector(".launch-foreground")).toBeNull();
  expect(running.every((animation) => animation.cancel.mock.calls.length === 1)).toBe(true);
  expect(invokeMock.mock.calls.filter(([name]) => name === "get_native_startup_status")).toHaveLength(1);
});

it("immediately releases recovery actions and never replays after a retry", async () => {
  installHarness({ rejectCommand: { command: "get_native_startup_status", error: new Error("unavailable") } });
  const { container } = render(<App />);
  expect(container.querySelector(".launch-foreground")).toBeInTheDocument();
  const retry = await screen.findByRole("button", { name: "重试打开账本" });
  expect(retry.closest("[inert]")).toBeNull();
  expect(container.querySelector(".launch-foreground")).toBeNull();
  const calls = animate.mock.calls.length;
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "2026 年 8 月" });
  expect(animate).toHaveBeenCalledTimes(calls);
});

function renderFrame() {
  return render(
    <LaunchFrame>
      <div className="brand-mark" />
      <span className="brand-name">Aplena</span>
      <button>工作区</button>
    </LaunchFrame>,
  );
}

it("bypasses all motion when reduced motion is requested", () => {
  motion.matches = true;
  renderFrame();
  expect(animate).not.toHaveBeenCalled();
  expect(screen.getByRole("button").closest("[inert]")).toBeNull();
});

it("keeps the app available if the WebView rejects a keyframe", async () => {
  animate.mockImplementationOnce(() => { throw new TypeError("Unsupported animation"); });
  const { container } = renderFrame();
  await waitFor(() => expect(container.querySelector(".launch-foreground")).toBeNull());
  expect(screen.getByRole("button").closest("[inert]")).toBeNull();
});

it.each(["click", "keyboard", "resize", "motion change", "stalled animation"])("releases the workspace on %s", (event) => {
  vi.useFakeTimers();
  const { container } = renderFrame();
  const overlay = container.querySelector(".launch-foreground")!;
  expect(overlay).toBeInTheDocument();
  if (event === "click") fireEvent.click(overlay);
  if (event === "keyboard") fireEvent.keyDown(window, { key: "Escape" });
  if (event === "resize") fireEvent(window, new Event("resize"));
  if (event === "motion change") act(() => { motion.dispatchEvent(new Event("change")); });
  if (event === "stalled animation") act(() => { vi.advanceTimersByTime(3800); });
  expect(overlay).not.toBeInTheDocument();
  expect(screen.getByRole("button").closest("[inert]")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});
