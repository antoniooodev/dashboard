// Fills the desk of the demonstration: folders, files, orders, events and tasks.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import readXlsxFile from "../../frontend/node_modules/read-excel-file/universal-single-thread/index.js";
import { notePdf } from "../../frontend/app/(faldone)/pdf/note-pdf.ts";
import { readWorkbook } from "../../frontend/app/(faldone)/spese/workbook.ts";
import { workbook } from "./workbook.mjs";
import { orderRows } from "./words.mjs";

const folder = (person, base, title, parent = null) => {
  const id = randomUUID();
  return person
    .call("PUT", `${base}/storage/folders/${id}`, {
      name: title,
      scope: "personal",
      access_mode: "read",
      revision: 0,
      ...(parent && { parent_id: parent }),
    })
    .then(() => id);
};
/** Keeps a file under an address of the API, and gives back its identifier. */
const upload = async (person, address, filename, bytes) => {
  const id = randomUUID();
  await person.call("PUT", `${address}/${id}`, {
    filename,
    data: Buffer.from(bytes).toString("base64"),
  });
  return id;
};
const filesOf = (base, where) => `${base}/storage/folders/${where}/files`;
/** An order as the import of Spese reads it, with the words of the reader. */
async function readOrder(bytes, language) {
  const sheets = await readXlsxFile(new Uint8Array(bytes).buffer);
  const { order } = readWorkbook(
    sheets.map(({ sheet, data }) => ({ name: sheet, rows: data })),
  );
  const phrases =
    language === "en"
      ? {}
      : JSON.parse(
          await readFile(`frontend/app/languages/${language}.json`, "utf8"),
        );
  const category = (key) => phrases[key] ?? key;
  return {
    description: `${order.title}, ${order.supplier}`,
    spent_on: order.day,
    amount: order.amount,
    currency: order.currency,
    category: category(order.lines[0].category),
    project_id: null,
    lines: order.lines.map((line) => ({
      ...line,
      category: category(line.category),
    })),
  };
}
const complexOrder = new URL("complex-order.xlsx", import.meta.url);
const instant = (time) => new Date(time).toISOString().replace(/\.\d+/, "");

/** Each step runs once for a workspace. */
export const steps = {
  async colleague({ peer, base, owner }) {
    const { projects } = await owner.call("GET", base + "/overview");
    const portal = projects.find(
      (project) => project.name === "Portale clienti",
    );
    if (portal)
      await owner.call(
        "PUT",
        `${base}/projects/${portal.id}/members/${peer.id}`,
        { role: "member", version: 0 },
      );
  },
  async desk({ owner, base, own, kept }) {
    const [clients, contracts, orders, ideas] = own.folders;
    const root = await folder(owner, base, clients);
    kept.contracts = await folder(owner, base, contracts, root);
    kept.orders = await folder(owner, base, orders, root);
    await folder(owner, base, ideas);
    const note = await owner.call("POST", base + "/notes/import", {
      title: own.note[0],
      markdown: own.note[1],
    });
    await owner.call("PUT", `${base}/desk/notes/${note.id}`, {
      folder_id: root,
    });
  },
  async guide({ owner, base, own }) {
    // A page with every format of the editor.
    const [title, markdown] = own.guide;
    await owner.call("POST", base + "/notes/import", { title, markdown });
  },
  async files({ owner, base, own, kept }) {
    if (!kept.contracts) throw new Error("The folders are missing.");
    const { bytes } = await notePdf(...own.contract);
    kept.contract = await upload(
      owner,
      filesOf(base, kept.contracts),
      own.contract[0] + ".pdf",
      bytes,
    );
  },
  async order({ owner, base, own, language, today }) {
    const bytes = workbook({ [own.order[0]]: orderRows(language, today) });
    await owner.create(
      base + "/finance/expenses",
      await readOrder(bytes, language),
    );
  },
  async complex({ owner, base, kept, language }) {
    // Four sheets with sections, discounts, two rates of VAT and formulas.
    const bytes = await readFile(complexOrder);
    kept.expense ??= (
      await owner.create(
        base + "/finance/expenses",
        await readOrder(bytes, language),
      )
    ).id;
    await upload(
      owner,
      `${base}/finance/expenses/${kept.expense}/receipts`,
      "Ordine 2026-118.xlsx",
      bytes,
    );
    if (kept.orders)
      await upload(
        owner,
        filesOf(base, kept.orders),
        "Ordine 2026-118.xlsx",
        bytes,
      );
  },
  async calendar({ owner, base, own, today }) {
    const at = (days, time) =>
      new Date(
        Date.parse(`${today}T${time}:00Z`) + days * 86400000,
      ).toISOString();
    const [lunch, review, focus] = own.events;
    for (const [title, start, end] of [
      [lunch, at(0, "12:00"), at(0, "13:00")],
      [focus, at(1, "08:00"), at(1, "10:00")],
      [review, at(2, "14:00"), at(2, "15:30")],
      [lunch, at(7, "12:00"), at(7, "13:00")],
    ])
      await owner.create(base + "/calendar/events", {
        title,
        kind: "timed",
        starts_at: instant(start),
        ends_at: instant(end),
        time_zone: "Europe/Rome",
        visibility: "personal",
      });
  },
  async tasks({ owner, base, own, kept, today }) {
    // The first look sets the moment after which a task is new.
    await owner.call("GET", base + "/signals");
    const { projects } = await owner.call("GET", base + "/overview");
    const project = (
      projects.find((one) => one.name === "Portale clienti") ?? projects[0]
    )?.id;
    if (!project) return;
    const add = async (title, days, more = {}) =>
      (
        await owner.create(base + "/tasks", {
          title,
          project_id: project,
          due: new Date(Date.parse(today) + days * 86400000)
            .toISOString()
            .slice(0, 10),
          priority: "Media",
          ...more,
        })
      ).id;
    const [sign] = [
      await add(own.tasks[0], 1, { priority: "Alta" }),
      await add(own.tasks[1], 2, { priority: "Alta" }),
    ];
    // A tree for the board: parts of a whole, and tasks that wait for others.
    const { plan } = own;
    const release = await add(plan.release, 18, {
      milestone: true,
      priority: "Alta",
    });
    const design = await add(plan.design, 3, {
      parent_id: release,
      checklist: plan.steps.map((text, at) => ({
        id: randomUUID(),
        text,
        checked: at < 2,
      })),
    });
    await add(plan.logos, -1, { parent_id: design });
    await add(plan.look, 1, { parent_id: design });
    const texts = await add(plan.texts, 5, { parent_id: release });
    const trial = await add(plan.trial, 9, {
      parent_id: release,
      priority: "Urgente",
    });
    for (const [task, first] of [
      [texts, design],
      [trial, texts],
    ])
      await owner.create(`${base}/tasks/${task}/relationships/dependencies`, {
        task_id: first,
      });
    kept.sign = sign;
  },
  async papers({ owner, base, kept }) {
    if (!kept.contract || !kept.sign) throw new Error("The files are missing.");
    await owner.create(`${base}/tasks/${kept.sign}/links`, {
      kind: "file",
      resource_id: kept.contract,
    });
  },
};

/** Two files in one archive, which the reader accepts or refuses. */
export async function sendParcel(peer, base, reader, own) {
  const { name: title, text, questions, note } = own.parcel;
  const from = await folder(peer, base, title);
  const { bytes } = await notePdf(...text);
  const files = [
    await upload(peer, filesOf(base, from), text[0] + ".pdf", bytes),
    await upload(
      peer,
      filesOf(base, from),
      questions[0] + ".txt",
      Buffer.from(questions[1]),
    ),
  ];
  await peer.call("POST", base + "/storage/transfers", {
    id: randomUUID(),
    recipient_id: reader,
    message: note,
    archive: title + ".zip",
    files,
  });
}
/** Files for the simulated colleague are welcome. */
export async function acceptFiles(peer, base) {
  const { items } = await peer.call("GET", base + "/storage/transfers");
  const waiting = items.filter(({ own, status }) => !own && status === "sent");
  for (const { id, items: files } of waiting)
    await peer.call("POST", `${base}/storage/transfers/${id}/accept`, {
      name: files[0].name.slice(0, 100),
    });
  return waiting.length > 0;
}
