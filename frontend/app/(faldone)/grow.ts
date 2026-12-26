/**
 * Tells a panel which control opens it. The styles then start the panel from
 * the place and the size of that control, and take it back there on closing.
 */
export function grow(panel: HTMLElement, control: Element | null) {
  const from = control?.getBoundingClientRect();
  // A control that is hidden on this screen has no size.
  if (!from?.width) return panel.removeAttribute("data-from");
  panel.dataset.from = "";
  for (const [name, value] of Object.entries({
    x: from.left,
    y: from.top,
    right: document.documentElement.clientWidth - from.right,
    w: from.width,
    h: from.height,
  }))
    panel.style.setProperty("--from-" + name, value + "px");
}
