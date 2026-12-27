import assert from "node:assert/strict";
import { test } from "node:test";
import { answerTo, words } from "../scripts/demo/words.mjs";

test("the simulated colleague says the same things in every language", () => {
  const shape = (value) =>
    Array.isArray(value)
      ? value.map(shape)
      : typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, one]) => [key, shape(one)]),
          )
        : typeof value;
  for (const [language, own] of Object.entries(words))
    assert.deepEqual(shape(own), shape(words.en), language);
});

test("the answer follows what the message asks", () => {
  const { it, de } = words;
  assert.equal(answerTo("Ciao Giulia!", "it", 1), it.hello);
  assert.equal(answerTo("Dove trovo il contratto?", "it", 1), it.file);
  assert.equal(answerTo("Grazie mille", "it", 1), it.thanks);
  assert.equal(answerTo("Passt dir das Treffen?", "de", 1), de.meeting_answer);
  assert.equal(answerTo("Quanto manca?", "it", 1), it.question);
  assert.equal(answerTo("Ho finito", "it", 4), it.other[1]);
});
