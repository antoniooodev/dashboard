import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAmount } from "../frontend/app/(faldone)/spese/amount.ts";

test("an amount typed the Italian way becomes the exact decimal text", () => {
  for (const [typed, expected] of [
    ["148,50", "148.5"],
    ["1.234,56", "1234.56"],
    ["1 234,56", "1234.56"],
    ["1.234", "1234"],
    ["12.3", "12.3"],
    ["007", "7"],
    ["0,05", "0.05"],
    ["12,", "12"],
    ["123456789012345678,99", "123456789012345678.99"],
  ])
    assert.equal(parseAmount(typed, 2), expected, typed);
});

test("a dot keeps its decimal meaning in currencies with three decimals", () => {
  assert.equal(parseAmount("1.234", 3), "1.234");
  assert.equal(parseAmount("1.234,5", 3), "1234.5");
});

test("an unclear, empty or zero amount is refused", () => {
  for (const typed of [
    "",
    "0",
    "0,00",
    "-5",
    "12,345",
    "1,234.56",
    "12.34,5",
    "dieci",
    "1234567890123456789",
  ])
    assert.equal(parseAmount(typed, 2), null, typed);
  assert.equal(parseAmount("10,5", 0), null);
});

test("English swaps the marks of decimals and thousands", () => {
  for (const [typed, expected] of [
    ["148.50", "148.5"],
    ["1,234.56", "1234.56"],
    ["1,234", "1234"],
    ["12,3", "12.3"],
    ["1.234,56", null],
  ])
    assert.equal(parseAmount(typed, 2, "."), expected, typed);
});
