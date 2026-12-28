// Walks the application in every language. No text may stay in another one,
// and no screen may overflow because a language needs longer words.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkLayout } from "./helpers/layout.mjs";
import {
  finish,
  origin,
  owner,
  loaded,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const languages = ["en", "it", "es", "fr", "de"];
// TEST_LANGUAGES limits the round, so that parts can run on their own.
const round = process.env.TEST_LANGUAGES?.split(",") ?? languages;
const catalogs = Object.fromEntries(
  await Promise.all(
    languages.slice(1).map(async (language) => {
      const file = `../frontend/app/languages/${language}.json`;
      return [
        language,
        JSON.parse(await readFile(new URL(file, import.meta.url), "utf8")),
      ];
    }),
  ),
);
const phrases = Object.keys(catalogs.it);
const plain = (phrase) => phrase.replace(/::.*$/, "");
const textsOf = (language) =>
  language === "en" ? phrases.map(plain) : Object.values(catalogs[language]);
/** Names that are equal to a phrase of some language. */
const names = new Set(["Forma"]);
/** Texts that mean a language other than the one of the page. */
const foreign = Object.fromEntries(
  languages.map((language) => {
    const own = new Set(textsOf(language).map((text) => text.toLowerCase()));
    const others = new Set();
    for (const other of language === "en" ? ["it"] : ["en"])
      for (const text of textsOf(other))
        if (
          text.length > 3 &&
          !text.includes("{") &&
          !names.has(text) &&
          !own.has(text.toLowerCase())
        )
          others.add(text.toLowerCase());
    return [language, others];
  }),
);

/** Everything a page says, the closed menus and the accessible names included. */
const readPage = () => {
  const said = new Set();
  const add = (text) => {
    const clean = text?.replace(/\s+/g, " ").trim();
    if (clean && /\p{L}{2}/u.test(clean)) said.add(clean);
  };
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode())
    if (!nodes.currentNode.parentElement.closest("script, style"))
      add(nodes.currentNode.data);
  for (const element of document.querySelectorAll(
    "[aria-label], [placeholder], [title], [alt]",
  ))
    for (const name of ["aria-label", "placeholder", "title", "alt"])
      add(element.getAttribute(name));
  add(document.title);
  return [...said];
};
/** Texts and hints that are wider than the element that shows them. */
const readClipped = () => {
  const pen = document.createElement("canvas").getContext("2d");
  const clipped = [];
  for (const element of document.querySelectorAll("body *")) {
    if (!element.clientWidth || element.closest(".visually-hidden, svg"))
      continue;
    // A round button shows its icon and keeps its name for assistive technology.
    const control = element.closest("button, a");
    if (control?.clientWidth < 57 && control.querySelector("svg")) continue;
    const style = getComputedStyle(element);
    if (element.placeholder && !element.value) {
      pen.font = style.font;
      const room =
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const lines = element.matches("textarea") ? element.rows : 1;
      if (pen.measureText(element.placeholder).width > room * lines + 1)
        clipped.push(element.placeholder);
      continue;
    }
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.data)
      .join("")
      .trim();
    if (
      text &&
      element.scrollWidth > element.clientWidth + 1 &&
      !["auto", "scroll"].includes(style.overflowX) &&
      style.textOverflow !== "ellipsis" &&
      !element.querySelector(".visually-hidden")
    )
      clipped.push(text);
  }
  return clipped;
};

/** The address of a screen with its section and the kind of its sheets. */
const key = (address) => {
  const url = new URL(address, origin);
  const parameters = [...url.searchParams].flatMap(([name, value]) =>
    name === "sheet"
      ? ["sheet=" + value.split(":")[0]]
      : ["section", "tab", "view"].includes(name)
        ? [name + "=" + value]
        : [],
  );
  return [url.pathname, ...parameters].join(" ");
};
const skipped = /^\/(api|cassaforte|vault)|^\/$|\.(webp|svg|csv|xlsx)$/;

async function walk(language) {
  const person = await signIn({ language });
  const { workspaces } = await person.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  // The reader administers everything, so that every section opens.
  await owner.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [workspace, person.id],
  );
  const page = await watch(person.context);
  // Several languages share one computer.
  page.setDefaultTimeout(30_000);
  const own = new Set(textsOf(language));
  // Titles of records may be longer than their place; the interface may not.
  const clipped = async () =>
    (await page.evaluate(readClipped)).filter((text) => own.has(text));
  const found = [];
  const texts = {};
  const start = [
    "settimana",
    "agenda",
    "progetti",
    "attivita",
    "documenti",
    "messaggi",
    "riunioni",
    "numeri",
    "spese",
    "magazzino",
    "cerca",
    "amministrazione",
    "piattaforma",
    "profilo",
  ].map((path) => `${origin}/${path}?w=${workspace}`);
  const queue = [...start];
  const seen = new Set(queue.map(key));
  const enqueue = (address, depth) => {
    const url = new URL(address, origin);
    if (url.origin !== origin || skipped.test(url.pathname) || depth > 1)
      return;
    const name = key(url);
    if (seen.has(name)) return;
    seen.add(name);
    queue.push(url.href);
    depths.set(url.href, depth + 1);
  };
  const depths = new Map();
  while (queue.length) {
    const address = queue.shift();
    const name = key(address);
    const depth = depths.get(address) ?? 0;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(address);
    await page.locator("main, [role=main], h1").first().waitFor();
    await loaded(page).catch(() => found.push(`${name} keeps loading`));
    assert.equal(await page.locator("html").getAttribute("lang"), language);
    const said = await page.evaluate(readPage);
    texts[name] = said;
    for (const text of said) {
      const words = text.toLowerCase().replace(/[.:…]$/, "");
      if (
        foreign[language].has(text.toLowerCase()) ||
        foreign[language].has(words) ||
        /::|\{\w+\}|undefined|\[object/.test(text)
      )
        found.push(`${name}: ${text}`);
    }
    for (const text of await clipped()) found.push(`${name} clips “${text}”`);
    await page.setViewportSize({ width: 360, height: 780 });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => done())),
    );
    const loose = await page.evaluate(() =>
      [...document.querySelectorAll(":not(label) > select")].flatMap(
        ({ parentElement }) =>
          [...parentElement.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.data.trim())
            .filter(Boolean),
      ),
    );
    for (const text of loose)
      found.push(`${name} shows “${text}” beside a filter`);
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )
    )
      found.push(`${name} scrolls sideways on a phone`);
    for (const text of await clipped())
      found.push(`${name} clips “${text}” on a phone`);
    if (depth === 0 && process.env.TEST_SCREENSHOTS)
      await checkLayout(page, `languages-${language}-${name.slice(1)}-phone`);
    const next = await page.evaluate(() => [
      [...document.querySelectorAll("a[href]")].map((link) => link.href),
      [...document.querySelectorAll("[data-opens]")].map(
        (control) => control.dataset.opens,
      ),
    ]);
    for (const link of next[0]) enqueue(link, depth);
    for (const sheet of next[1]) {
      const url = new URL(address);
      url.searchParams.append("sheet", sheet);
      enqueue(url, depth);
    }
    // Sections are buttons that change the address.
    if (depth === 0) {
      await page.setViewportSize({ width: 1440, height: 900 });
      const tabs = page.locator(
        "nav.places button, nav.choices button, nav.section-tabs button, nav.ledger-tabs button, nav.section-bar .track button",
      );
      for (let index = 0; index < (await tabs.count()); index++) {
        await tabs.nth(index).click();
        await page.waitForTimeout(60);
        enqueue(page.url(), depth);
      }
      // The first page of an area leaves the screen when a section opens.
      const rows = page.locator(".hub-links button");
      for (let index = 0; index < (await rows.count()); index++) {
        await rows.nth(index).click();
        await page.locator("nav.section-bar").waitFor();
        enqueue(page.url(), depth);
        await page.goBack();
        await rows.first().waitFor();
      }
    }
  }
  await person.context.close();
  return { language, found, texts };
}

try {
  const results = await Promise.all(round.map(walk));
  const folder = process.env.TEST_LANGUAGE_TEXTS;
  if (folder) {
    await mkdir(folder, { recursive: true });
    for (const { language, texts } of results)
      await writeFile(
        join(folder, language + ".json"),
        JSON.stringify(texts, null, 1),
      );
  }
  for (const { language, texts } of results)
    console.log(language, Object.keys(texts).length, "screens and sheets");
  assert.deepEqual(
    results.flatMap(({ language, found }) =>
      found.map((text) => `${language} ${text}`),
    ),
    [],
  );
  console.log("Languages check passed.");
} finally {
  await finish();
}
