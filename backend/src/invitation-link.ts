import { createHmac, randomInt } from "node:crypto";

// Without I, L, O and U, which people misread or misspell.
const codeAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const invitationCode = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** Forty random bits. Guesses are limited and the invitation lasts one day. */
export const newInvitationCode = () =>
  Array.from({ length: 8 }, () => codeAlphabet[randomInt(32)]).join("");

export function invitationMailKey(value: string | undefined) {
  if (value === undefined) return null;
  if (!/^[a-f0-9]{64}$/i.test(value))
    throw new Error("INVITATION_MAIL_TOKEN_KEY must be a 32-byte hex key.");
  return Buffer.from(value, "hex");
}

export function invitationMailSecret(
  key: Buffer,
  workspace: string,
  nonce: string,
) {
  return createHmac("sha256", key)
    .update(
      "forma.workspace-invitation.v1:" + workspace.toLowerCase() + ":" + nonce,
    )
    .digest("hex");
}
