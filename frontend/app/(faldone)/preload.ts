import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { read } from "../answers";
import { localEventDay, request, type Overview, type Profile } from "../model";
import { period } from "./agenda/period";
import { useVault } from "./cassaforte/frame";
import { chatPrefix } from "./messaggi/chat";
import type { ThreadPage } from "./messaggi/thread-list";
import { monthDays } from "./spese/model";
import { splitSheet } from "./shelf";
import { boardEvents } from "./settimana/window";
import { addDays } from "./week";

const apiPrefix = "/api/v1/";
/** A failure is not a problem here. The screen reads again and explains it. */
const fetchAhead = <T>(path: string, prefix = apiPrefix) =>
  read(prefix + path, () => request<T>(path, undefined, prefix)).catch(
    () => undefined,
  );

const codeAhead = (part: Promise<unknown>) => void part.catch(() => undefined);

/**
 * What each area reads first, in the order of the menu. These are the same
 * addresses that the screens ask for, and `pnpm test:instant` compares them.
 */
function firstReads(
  workspace: string,
  { modules, warehouseLevel }: Overview,
  today: string,
) {
  const base = `workspaces/${workspace}`;
  const { days } = period("week", today);
  const month = monthDays(today.slice(0, 7));
  const expenses = base + "/finance/expenses";
  const reads: [string, boolean | undefined][] = [
    [base + "/board", modules.tasks],
    [boardEvents(workspace, today), modules.calendar],
    [
      `${base}/calendar/events?from=${days[0]}&to=${days.at(-1)}`,
      modules.calendar,
    ],
    [base + "/calendar/resources", modules.calendar],
    [base + "/calendar/feeds", modules.calendar],
    [base + "/desk", modules.notes || modules.storage],
    [base + "/documents", modules.notes || modules.storage],
    [base + "/storage/folders", modules.storage],
    [base + "/storage/transfers", modules.storage],
    [expenses + "?" + new URLSearchParams(month), modules.finance],
    [expenses + "/summary", modules.finance],
    [expenses + "/claim-options", modules.finance],
    [expenses + "/categories", modules.finance],
    [expenses + "/project-options", modules.finance],
    [expenses + "/report-access", modules.finance],
    [base + "/warehouse", modules.warehouse],
    [base + "/warehouse/articles", modules.warehouse],
    [base + "/warehouse/places", modules.warehouse],
    [base + "/warehouse/movements", modules.warehouse],
    // Readers of the catalogue see no orders.
    [
      base + "/warehouse/orders",
      modules.warehouse && warehouseLevel !== "read",
    ],
    [base + "/teams", true],
    [
      `${base}/overview/reports?from=${addDays(today, -29)}&through=${today}&group=day`,
      true,
    ],
    [base + "/meetings", modules.meetings],
    [base + "/meeting-rooms", modules.meetings],
  ];
  return reads.filter(([, available]) => available).map(([path]) => path);
}

/** The first conversation opens with the messages, so it is read as well. */
async function readMessages(workspace: string) {
  const threads = `workspaces/${workspace}/threads`;
  const list = await fetchAhead<ThreadPage>(threads, chatPrefix);
  const first = list?.items[0]?.id;
  if (!first) return;
  await fetchAhead(`${threads}/${first}`, chatPrefix);
  await fetchAhead(`${threads}/${first}/resources`, chatPrefix);
  await fetchAhead(`workspaces/${workspace}/calls?thread=${first}`);
}

/** What a sheet or a link reads first, when the pointer or the focus is on it. */
function readTarget(control: HTMLElement, workspace: string) {
  const base = `workspaces/${workspace}`;
  const [kind, rest] = splitSheet(control.dataset.opens ?? "");
  const [id] = rest.split("/");
  const paths: Record<string, string> = {
    task: `/tasks/${id}/details`,
    note: `/notes/${id}`,
    expense: `/finance/expenses/${id}`,
    claim: `/finance/expenses/${id}/claim`,
    person: `/people/${id}`,
    article: `/warehouse/articles/${id}`,
  };
  if (kind === "thread")
    return void fetchAhead(`${base}/threads/${id}`, chatPrefix);
  if (kind === "file") {
    void fetchAhead(base + "/storage/folders");
    return void fetchAhead(`${base}/storage/folders/${id}/files`);
  }
  if (id && kind in paths) return void fetchAhead(base + paths[kind]);
  const href = control.getAttribute("href");
  if (!href?.startsWith("/")) return;
  const address = new URL(href, location.origin).searchParams;
  if (address.get("w") !== workspace) return;
  const project = address.get("project");
  const meeting = address.get("meeting");
  const thread = address.get("thread");
  if (project && href.startsWith("/progetti")) {
    void fetchAhead(`${base}/projects/${project}/details`);
    void fetchAhead(`${base}/projects/${project}/overview`);
    void fetchAhead(`${base}/projects/${project}/timeline`);
  }
  if (meeting) void fetchAhead(`${base}/meetings/${meeting}`);
  if (thread && !address.has("message"))
    void fetchAhead(`${base}/threads/${thread}`, chatPrefix);
}

/** The workspace that is ready. Each one is prepared once in a visit. */
let prepared = "";

/**
 * Gets every area ready while the first one is on screen, so that moving
 * between them waits for nothing. The addresses are those of the menu, because
 * the router keeps one page for each of them.
 */
export function usePreload(
  profile: Profile,
  workspace: string,
  overview: Overview,
  screens: string[],
) {
  const router = useRouter();
  const { prepare } = useVault();
  const vault = profile.personal_vault_preview_url;
  const addresses = screens.join("\n");
  useEffect(() => {
    if (prepared === workspace) return;
    const saver = (navigator as { connection?: { saveData?: boolean } })
      .connection?.saveData;
    // Whoever saves data loads each area when it opens.
    if (saver) return;
    const timer = setTimeout(async () => {
      prepared = workspace;
      // By default only the frame of a page would load, without its code.
      for (const address of addresses.split("\n"))
        router.prefetch(address, { kind: PrefetchKind.FULL });
      // These parts are apart from the pages that show them.
      if (overview.modules.notes) codeAhead(import("./note/note-editor"));
      if (overview.modules.warehouse) codeAhead(import("./magazzino/sheets"));
      if (overview.modules.meetings) codeAhead(import("./room/stage"));
      const today = localEventDay(new Date().toISOString(), profile.timezone);
      const waiting = firstReads(workspace, overview, today);
      if (overview.modules.chat) void readMessages(workspace);
      // A few at a time, so that what the reader does next comes first.
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let path; (path = waiting.shift());) await fetchAhead(path);
        }),
      );
      // The engines of documents are the largest parts, so they come late.
      if (overview.modules.storage) {
        codeAhead(import("./reader/pdf-page"));
        codeAhead(import("./reader/word-page"));
        codeAhead(import("./reader/sheet-page"));
        codeAhead(import("./reader/slides-page"));
        codeAhead(import("./reader/image-page"));
        codeAhead(import("./reader/text-page"));
      }
      // The vault is an application of its own, so it comes last.
      if (vault) prepare(vault);
    }, 150);
    return () => clearTimeout(timer);
  }, [
    workspace,
    addresses,
    overview,
    profile.timezone,
    router,
    vault,
    prepare,
  ]);
  useEffect(() => {
    let last: Element | null = null;
    function aim({ target }: Event) {
      const control =
        target instanceof Element
          ? target.closest<HTMLElement>("[data-opens], a[href]")
          : null;
      if (control === last) return;
      last = control;
      if (control) readTarget(control, workspace);
    }
    const signals = ["pointerover", "pointerdown", "focusin"] as const;
    for (const signal of signals) document.addEventListener(signal, aim);
    return () => {
      for (const signal of signals) document.removeEventListener(signal, aim);
    };
  }, [workspace]);
}
