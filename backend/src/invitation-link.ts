import { createHmac } from "node:crypto";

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
