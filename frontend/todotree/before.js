/*
 * Runs before ToDoTree, in a frame without an origin of its own. It answers for
 * the storage that the frame does not have, talks with the dashboard and shows
 * the texts in the language of the reader.
 */
(() => {
  "use strict";
  const home = new URL(location.href).origin;
  const kept = new Map();
  const storage = {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, String(value)),
    removeItem: (key) => void kept.delete(key),
    clear: () => kept.clear(),
    key: (index) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  for (const name of ["localStorage", "sessionStorage"])
    Object.defineProperty(window, name, { value: storage });
  // The dashboard keeps the data, so no other tab and no database take part.
  Object.defineProperty(window, "indexedDB", { value: undefined });
  delete window.BroadcastChannel;
  // Nothing leaves this frame: its own backup and sync have no address here.
  window.fetch = () => Promise.reject(new TypeError("No network here"));

  const forma = {
    first: null,
    receive: () => {},
    send: (message) => parent.postMessage({ todotree: message }, home),
  };
  window.forma = forma;
  addEventListener("message", (event) => {
    if (event.source !== parent || event.origin !== home) return;
    const message = event.data?.forma;
    if (!message) return;
    if (forma.first) return forma.receive(message);
    // The page around may start to listen after this one is ready.
    if (message.hello) return forma.send({ ready: true });
    if (!message.start) return;
    forma.first = message.start;
    speak(message.start);
    window.startToDoTree();
  });
  addEventListener(
    "keydown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k")
        return;
      event.preventDefault();
      event.stopPropagation();
      forma.send({ search: true });
    },
    true,
  );
  addEventListener("DOMContentLoaded", () => forma.send({ ready: true }));

  /** Shows the texts of ToDoTree in the language of the reader. */
  function speak({ language, phrases, patterns }) {
    document.documentElement.lang = language;
    const plain = Date.prototype.toLocaleDateString;
    Date.prototype.toLocaleDateString = function (_, options) {
      return plain.call(this, language, options);
    };
    const shapes = patterns.map(([from, to]) => [new RegExp(from, "u"), to]);
    const said = new Set(Object.values(phrases));
    const say = (text) => {
      const words = text.trim();
      if (!words || said.has(words)) return text;
      let next = Object.hasOwn(phrases, words) ? phrases[words] : null;
      if (next === null) {
        const shape = shapes.find(([from]) => from.test(words));
        if (shape) next = words.replace(shape[0], shape[1]);
      }
      if (next === null || next === words) return text;
      said.add(next);
      return text.replace(words, () => next);
    };
    // Names that people wrote stay as they are.
    const written =
      ".txt, .tlrow b, #treeName, #crumbs [data-id]:not([data-id='']), .forma-chips, [data-written]";
    const attributes = ["title", "aria-label", "placeholder", "data-tip"];
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.parentElement?.closest(written + ", script, style")) return;
        const next = say(node.data);
        if (next !== node.data) node.data = next;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(written + ", script, style")) return;
        if (!node.matches(".node"))
          for (const name of attributes) {
            const text = node.getAttribute(name);
            const next = text && say(text);
            if (text && next !== text) node.setAttribute(name, next);
          }
        node.childNodes.forEach(visit);
      }
    };
    // The name of a node says what it shows, in the same language and order.
    const name = (node) => {
      const label = node.getAttribute("aria-label");
      if (!label) return;
      const shown = [];
      const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const { data, parentElement } = walk.currentNode;
        if (
          data.trim() &&
          !parentElement.closest("svg") &&
          parentElement.checkVisibility()
        )
          shown.push(data.trim());
      }
      if (!shown.length) return;
      if (node.classList.contains("done")) shown.push(", " + say("done"));
      const next = shown
        .join(" ")
        // Signs say nothing when they are read aloud.
        .replace(/[☑☐≡]\s*/g, "")
        .replace(" , ", ", ");
      if (next !== label) node.setAttribute("aria-label", next);
    };
    visit(document.body);
    new MutationObserver((changes) => {
      const nodes = new Set();
      for (const { type, target, addedNodes } of changes) {
        if (type === "childList") addedNodes.forEach(visit);
        else visit(target);
        const around =
          target.nodeType === Node.TEXT_NODE ? target.parentElement : target;
        const node = around?.closest(".node");
        if (node) nodes.add(node);
        for (const added of addedNodes)
          if (added.nodeType === Node.ELEMENT_NODE)
            added.querySelectorAll(".node").forEach((one) => nodes.add(one));
      }
      nodes.forEach(name);
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...attributes, "class", "hidden"],
    });
    const ask = window.confirm.bind(window);
    window.confirm = (text) => ask(say(text));
  }
})();
