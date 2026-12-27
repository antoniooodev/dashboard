import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { origin, owner, signIn, watch } from "./faldone.mjs";

export const fixture = (name) =>
  readFile(new URL("../fixtures/" + name, import.meta.url));
/** The order of the demonstration, with four sheets and formulas. */
export const complexOrder = () =>
  readFile(new URL("../../scripts/demo/complex-order.xlsx", import.meta.url));
export const until = async (probe, message) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(message);
};

/** An A4 page with a line of text and a cross-reference table. */
export function contract() {
  const words = "BT /F1 14 Tf 60 700 Td (Accordo sintetico) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${words.length} >>\nstream\n${words}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    `${body}xref\n0 7\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  );
}

/** A shared folder, the person who writes in it, a colleague and its window. */
export async function library() {
  const writer = await signIn();
  const peer = await signIn();
  const workspace = (await writer.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  const base = "workspaces/" + workspace;
  const folder = crypto.randomUUID();
  await writer.call("PUT", `${base}/storage/folders/${folder}`, {
    name: "Lettore",
    scope: "workspace",
    access_mode: "read",
    revision: 0,
  });
  const listing = () =>
    writer.call("GET", `${base}/storage/folders/${folder}/files`);
  const put = async (filename, bytes) => {
    const id = crypto.randomUUID();
    await writer.call("PUT", `${base}/storage/folders/${folder}/files/${id}`, {
      filename,
      data: Buffer.from(bytes).toString("base64"),
    });
    return id;
  };
  const read = async (id) => {
    const response = await writer.context.request.get(
      `${origin}/api/v1/${base}/storage/folders/${folder}/files/${id}`,
    );
    assert.equal(response.status(), 200);
    return response.body();
  };
  const revision = async (id) =>
    (await listing()).files.find((file) => file.id === id).file_revision;
  const found = async (words) =>
    (
      await writer.call(
        "GET",
        `${base}/search?type=files&q=${encodeURIComponent(words)}`,
      )
    ).items.map(({ id }) => id);

  const page = await watch(writer.context);
  const reader = (name) => page.getByRole("dialog", { name, exact: true });
  const show = async (name, id, on = page) => {
    await on.goto(
      `${origin}/documenti?w=${workspace}&place=folder:${folder}&sheet=file:${folder}/${id}`,
    );
    const window = on.getByRole("dialog", { name, exact: true });
    await window.waitFor();
    return window;
  };
  const save = async (window, id, version) => {
    await window.getByRole("button", { name: "Salva", exact: true }).click();
    await window.getByText("Salvato").waitFor();
    assert.equal(await revision(id), version);
  };

  return {
    workspace,
    folder,
    peer,
    page,
    put,
    read,
    revision,
    found,
    reader,
    show,
    save,
  };
}
