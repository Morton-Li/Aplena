import { useLayoutEffect, useRef, type RefObject } from "react";

const selector = "button, a[href], input, select, textarea, [tabindex]";
const layers: HTMLElement[] = [];
const madeInert = new Set<HTMLElement>();

// Dialogs and drawers are portalled into sibling backdrops. A listbox portal
// belongs to the current layer and handles its own keyboard events.
function updateBackground() {
  const backdrop = layers.at(-1)?.parentElement;
  for (const element of madeInert) {
    element.removeAttribute("inert");
  }
  madeInert.clear();
  if (!backdrop) return;
  for (const node of document.body.children) {
    if (!(node instanceof HTMLElement) || node === backdrop || node.hasAttribute("inert")
      || node.matches("#select-portal-root, .select-portal-layer, script, style")) continue;
    node.setAttribute("inert", "");
    madeInert.add(node);
  }
}

function controls(surface: HTMLElement) {
  return Array.from(surface.querySelectorAll<HTMLElement>(selector)).filter((element) =>
    element.tabIndex >= 0 && !element.matches(":disabled, [type=hidden]") &&
    !element.closest("[hidden], [inert], [aria-hidden=true]") &&
    getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden",
  );
}

export function useModalFocus(ref: RefObject<HTMLElement | null>) {
  const previous = useRef(document.activeElement);
  useLayoutEffect(() => {
    const surface = ref.current;
    if (!surface) return;
    const trigger = previous.current;
    layers.push(surface);
    updateBackground();
    if (!surface.contains(document.activeElement)) {
      const initial = surface.querySelector<HTMLElement>("[autofocus], [data-dialog-initial-focus], [data-drawer-initial-focus]");
      (initial ?? controls(surface)[0] ?? surface).focus();
    }

    function onTab(event: KeyboardEvent) {
      if (event.key !== "Tab" || !surface || surface !== layers.at(-1)) return;
      const items = controls(surface);
      const index = items.findIndex((item) => item === document.activeElement);
      if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (items.at(event.shiftKey ? -1 : 0) ?? surface).focus();
      }
    }
    document.addEventListener("keydown", onTab);
    return () => {
      document.removeEventListener("keydown", onTab);
      const wasTop = layers.at(-1) === surface;
      layers.splice(layers.indexOf(surface), 1);
      updateBackground();
      if (!wasTop) return;
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.closest("[inert]")) trigger.focus();
      else layers.at(-1)?.focus();
    };
  }, [ref]);

  // Disabling the focused submit button can leave the body focused.
  useLayoutEffect(() => {
    if (ref.current === layers.at(-1) && document.activeElement === document.body) {
      ref.current?.focus({ preventScroll: true });
    }
  });
}
