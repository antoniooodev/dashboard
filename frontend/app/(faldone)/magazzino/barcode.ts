/**
 * Bars of the two codes that the labels need. Each result is a string of
 * modules, where "1" is a dark one. EAN-13 names articles and Code 39 takes
 * letters, for places and for the codes that people already use.
 */
const odd = [
  "0001101",
  "0011001",
  "0010011",
  "0111101",
  "0100011",
  "0110001",
  "0101111",
  "0111011",
  "0110111",
  "0001011",
];
const flip = (bits: string) =>
  [...bits].map((bit) => (bit === "1" ? "0" : "1")).join("");
const turn = (bits: string) => [...bits].reverse().join("");
/** The first digit has no bars. It chooses the set of the six on the left. */
const sets = [
  "OOOOOO",
  "OOEOEE",
  "OOEEOE",
  "OOEEEO",
  "OEOOEE",
  "OEEOOE",
  "OEEEOO",
  "OEOEOE",
  "OEOEEO",
  "OEEOEO",
];
export function validEan13(code: string) {
  if (!/^\d{13}$/.test(code)) return false;
  const sum = [...code].reduce(
    (total, digit, at) => total + Number(digit) * (at % 2 ? 3 : 1),
    0,
  );
  return sum % 10 === 0;
}
function ean13(code: string) {
  const digits = [...code].map(Number);
  const set = sets[digits[0]];
  const left = digits
    .slice(1, 7)
    .map((digit, at) =>
      set[at] === "O" ? odd[digit] : turn(flip(odd[digit])),
    );
  const right = digits.slice(7).map((digit) => flip(odd[digit]));
  return "101" + left.join("") + "01010" + right.join("") + "101";
}

const letters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*";
/** Wide elements of each letter, as nine bits from the first bar on. */
const wide = [
  0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124, 0x064, 0x109,
  0x049, 0x148, 0x019, 0x118, 0x058, 0x00d, 0x10c, 0x04c, 0x01c, 0x103, 0x043,
  0x142, 0x013, 0x112, 0x052, 0x007, 0x106, 0x046, 0x016, 0x181, 0x0c1, 0x1c0,
  0x091, 0x190, 0x0d0, 0x085, 0x184, 0x0c4, 0x0a8, 0x0a2, 0x08a, 0x02a, 0x094,
];
function code39(text: string) {
  return [...`*${text}*`]
    .map((letter) => {
      const pattern = wide[letters.indexOf(letter)];
      let bits = "";
      for (let at = 0; at < 9; at++)
        bits += (at % 2 ? "0" : "1").repeat((pattern >> (8 - at)) & 1 ? 3 : 1);
      return bits;
    })
    .join("0");
}

/** The bars of a code, or null when no scanner could read it. */
export function bars(code: string) {
  if (validEan13(code)) return ean13(code);
  // A twelve-digit code is the same number with a leading zero.
  if (validEan13("0" + code)) return ean13("0" + code);
  const text = code.toUpperCase();
  return text &&
    [...text].every((letter) => letters.slice(0, -1).includes(letter))
    ? code39(text)
    : null;
}
