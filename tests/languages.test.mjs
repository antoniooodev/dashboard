import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import desktop from "../desktop/texts.cjs";

const app = new URL("../frontend/app/", import.meta.url);
const translated = ["it", "es", "fr", "de"];
const catalogs = Object.fromEntries(
  await Promise.all(
    translated.map(async (language) => [
      language,
      JSON.parse(await readFile(new URL(`languages/${language}.json`, app))),
    ]),
  ),
);
const phrases = Object.keys(catalogs.it);
const places = (text) =>
  [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();

test("every language has every phrase", () => {
  for (const language of translated) {
    assert.deepEqual(Object.keys(catalogs[language]), phrases, language);
    for (const [phrase, text] of Object.entries(catalogs[language]))
      assert.ok(text.trim() === text && text, `${language}: ${phrase}`);
  }
});

test("translations keep the values of the phrase", () => {
  for (const language of translated)
    for (const [phrase, text] of Object.entries(catalogs[language]))
      assert.deepEqual(places(text), places(phrase), `${language}: ${phrase}`);
});

test("notes for the translators never reach the reader", () => {
  for (const language of translated)
    for (const text of Object.values(catalogs[language]))
      assert.doesNotMatch(text, /::/);
  // A note is worth its place only when some language needs the difference.
  const plain = (phrase) => phrase.replace(/::.*$/, "");
  for (const phrase of phrases)
    assert.ok(plain(phrase).trim(), `No text before the note: ${phrase}`);
});

test("the catalogs hold no phrase that the application stopped using", async () => {
  const files = (await readdir(app, { recursive: true })).filter((name) =>
    /\.tsx?$/.test(name),
  );
  const source = (
    await Promise.all(files.map((name) => readFile(new URL(name, app), "utf8")))
  ).join("\n");
  const unused = phrases.filter(
    // A phrase that holds quotation marks stands between single ones.
    (phrase) =>
      !source.includes(JSON.stringify(phrase)) &&
      !source.includes(`'${phrase}'`),
  );
  assert.deepEqual(unused, []);
});

test("the desktop shell speaks the same languages", async () => {
  const folder = new URL("../desktop/", import.meta.url);
  const read = (name) => readFile(new URL(name, folder), "utf8");
  const source = (
    await Promise.all(["main.cjs", "updates.cjs", "setup.js"].map(read))
  ).join("\n");
  const page = (await read("setup.html")).replace(/\s+/g, " ");
  for (const [phrase, texts] of Object.entries(desktop.texts)) {
    assert.deepEqual(Object.keys(texts), translated, phrase);
    for (const text of Object.values(texts))
      assert.deepEqual(places(text), places(phrase), phrase);
    assert.ok(
      source.includes(JSON.stringify(phrase)) || page.includes(phrase),
      `Unused: ${phrase}`,
    );
  }
  const wanted = [
    ...[...source.matchAll(/\bsay\(\s*("(?:[^"\\]|\\.)*")/g)].map(([, text]) =>
      JSON.parse(text),
    ),
    ...[...page.matchAll(/data-text[^>]*>\s*([^<]+?)\s*</g)].map(
      ([, text]) => text,
    ),
  ];
  assert.ok(wanted.length > 20);
  for (const phrase of wanted) assert.ok(desktop.texts[phrase], phrase);

  desktop.setLanguage("de");
  assert.equal(desktop.say("Later"), "Später");
  desktop.setLanguage("__proto__");
  assert.equal(desktop.say("Later"), "Later");
});
