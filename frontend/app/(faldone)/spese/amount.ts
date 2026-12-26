// Reads typed amounts. It imports nothing, so tests can load it.

/**
 * Turns "1.234,50", "1234.5" or "1 234,50" into the decimal text that the
 * service expects, or null. Amounts stay text, because numbers lose digits.
 * The decimal mark of the reader's language settles what "1.234" means.
 */
export function parseAmount(
  typed: string,
  fractionDigits: number,
  decimal: "." | "," = ",",
) {
  let text = typed.replace(/[\s\u00a0\u202f'’]/g, "");
  // Below, the comma keeps decimals. English writes the two marks the other way.
  if (decimal === ".")
    text = text.replace(/[.,]/g, (mark) => (mark === "." ? "," : "."));
  if (text.includes(",")) {
    // With a comma, dots can only separate thousands.
    if (!/^(\d+|\d{1,3}(\.\d{3})+),\d*$/.test(text)) return null;
    text = text.replaceAll(".", "").replace(",", ".");
  } else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(text) && fractionDigits < 3)
    // "1.234" means thousands, unless the currency has three decimals.
    text = text.replaceAll(".", "");
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (whole.length > 18 || fraction.length > fractionDigits) return null;
  if (whole === "0" && !fraction) return null;
  return fraction ? whole + "." + fraction : whole;
}
