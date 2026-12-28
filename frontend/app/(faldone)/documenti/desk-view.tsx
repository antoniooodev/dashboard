import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import {
  createFolder,
  deskPlace,
  extensionOf,
  importNote,
  makeNotePdf,
  itemsIn,
  mayChange,
  moveItem,
  pathTo,
  removeItem,
  renameItem,
  restoreItem,
  savePositions,
  sheetOf,
  uploadFile,
  type Desk,
  type DeskFolder,
  type DeskItem,
} from "./desk";
import { ItemName, ItemPicture, NameField } from "./desk-icon";
import {
  dropIcons,
  neighbour,
  placeIcons,
  type Cell,
  type Positions,
} from "./desk-layout";
import { DeskMenu, type MenuEntry } from "./desk-menu";
import { acceptedFiles, fileProblem, isArchive, uploadMessages } from "./files";
import {
  compress,
  leftOut,
  sendSheet,
  unpack,
  useTransfers,
} from "./transfers";
import { noteTitle } from "../note/model";

const cellWidth = 128;
const cellHeight = 146;
const noteTime = 10_000;
/** Pixels before a press becomes a drag. */
const slack = 5;
const trash = "trash";
/** The desk itself, as a place where things are dropped. */
const root = "desk";
const newFolder = "new";

const orders = {
  name: msg("Arrange by name"),
  kind: msg("Arrange by type"),
  date: msg("Arrange by date"),
};
type Order = keyof typeof orders;
const compare: Record<Order, (a: DeskItem, b: DeskItem) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
  kind: (a, b) => kindRank(a).localeCompare(kindRank(b)) || compare.name(a, b),
  date: (a, b) => b.at.localeCompare(a.at) || compare.name(a, b),
};
const kindRank = (item: DeskItem) =>
  item.kind === "folder"
    ? "0"
    : item.kind === "note"
      ? "1"
      : "2" + extensionOf(item.name);

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
const keyNames = () =>
  isMac()
    ? { folder: "⌥N", remove: "⌘⌫", rename: "F2" }
    : { folder: "Alt N", remove: "Ctrl Del", rename: "F2" };

interface Drag {
  /** The icon under the pointer, or null for a frame around several. */
  id: string | null;
  ids: string[];
  x: number;
  y: number;
  dx: number;
  dy: number;
  active: boolean;
  over: string | null;
  /** What was already selected when a frame started. */
  kept: ReadonlySet<string>;
}

export function DeskView({
  desk,
  place,
  enter,
  openTrash,
  children,
}: {
  /** The search and the other places, in the same bar. */
  children: React.ReactNode;
  desk: Desk;
  place: string | null;
  enter: (folder: string | null) => void;
  openTrash: () => void;
}) {
  const {
    id: workspace,
    overview,
    projects,
    revision,
    refresh,
    open,
  } = useWorkspace();
  const { notes, storage } = overview.modules;
  const path = useMemo(() => pathTo(desk.folders, place), [desk, place]);
  const here = path.at(-1) ?? null;
  const mayAdd = !here || here.writable;
  /** Items on their way out disappear before the service answers. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const items = useMemo(
    () => itemsIn(desk, place).filter(({ id }) => !leaving.has(id)),
    [desk, place, leaving],
  );
  const byId = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = area.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const columns = Math.max(3, Math.floor(width / cellWidth));
  const step = width / columns;
  // Phones have no room to arrange, so there the icons only flow.
  const free = width > 480;
  const [arranged, setArranged] = useState<Positions | null>(null);
  const saved = arranged ?? desk.positions[place ?? deskPlace] ?? nowhere;
  const [naming, setNaming] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: string; cell?: Cell } | null>(null);
  const cells = useMemo(() => {
    const ids = items.map(({ id }) => id);
    return placeIcons(
      draft ? [...ids, draft.id] : ids,
      !free
        ? nowhere
        : draft?.cell
          ? { ...saved, [draft.id]: draft.cell }
          : saved,
      columns,
    );
  }, [items, saved, columns, free, draft]);
  const rows = Math.max(0, ...[...cells.values()].map(([, row]) => row + 1));

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const chosen = items.filter(({ id }) => selected.has(id));
  const [menu, setMenu] = useState<{
    label: string;
    at: { x: number; y: number };
    entries: MenuEntry[];
  } | null>(null);
  const [note, setNote] = useState<{ text: string; undo?: () => void } | null>(
    null,
  );
  const { run, busy, problem, clear } = useAction(refresh);
  const received = (
    useTransfers(storage ? workspace : null, revision).data?.items ?? []
  ).filter(({ own, status }) => !own && status === "sent").length;
  const [refused, setRefused] = useState("");
  const [sending, setSending] = useState(0);
  const [incoming, setIncoming] = useState(false);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), noteTime);
    return () => clearTimeout(timer);
  }, [note]);
  // Hidden items are gone from the next answer, or they come back.
  useEffect(() => setLeaving(new Set()), [desk]);
  const say = (text: string, undo?: () => void) => {
    setRefused("");
    clear();
    setNote({ text, undo });
  };

  function arrange(next: Positions) {
    setArranged(next);
    savePositions(workspace, place, next).then(refresh, () =>
      setRefused(t("Couldn’t save where the icons are. Try again.")),
    );
  }
  function sort(order: Order) {
    const ordered = items.toSorted(compare[order]);
    arrange(
      Object.fromEntries(
        placeIcons(
          ordered.map(({ id }) => id),
          nowhere,
          columns,
        ),
      ),
    );
  }

  /** One failure stops the rest, and the desk shows what really happened. */
  async function move(moving: DeskItem[], target: string | null) {
    const allowed = moving.filter(
      (item) => mayChange(item) && item.id !== target,
    );
    if (!allowed.length)
      return setRefused(t("Only its owner can move or delete it."));
    const back = place;
    setLeaving(new Set(allowed.map(({ id }) => id)));
    setSelected(new Set());
    const moved: DeskItem[] = [];
    const done = await run(
      async () => {
        for (const item of allowed)
          moved.push(await moveItem(workspace, item, target));
      },
      {
        403: msg("Restricted files stay in restricted folders."),
        422: msg("A folder can’t go inside itself, or that deep."),
      },
    );
    if (!done) {
      setLeaving(new Set());
      return refresh();
    }
    const folder = desk.folders.find(({ id }) => id === target);
    const name = folder?.name ?? t("Desk");
    const opens =
      folder &&
      folder.scope !== "personal" &&
      folder.scope + folder.project_id !==
        (here?.scope ?? "personal") + (here?.project_id ?? null) &&
      allowed.some(({ kind }) => kind !== "note");
    say(
      (allowed.length === 1
        ? t("“{name}” is now in {folder}.", {
            name: allowed[0].name,
            folder: name,
          })
        : t("{count} items are now in {folder}.", {
            count: allowed.length,
            folder: name,
          })) +
        (opens
          ? " " +
            (folder.scope === "workspace"
              ? t("The whole workspace can see it there.")
              : t("The people of {project} can see it there.", {
                  project: projects.get(folder.project_id ?? "")?.name ?? "",
                }))
          : ""),
      () =>
        void run(async () => {
          setNote(null);
          for (const item of moved) await moveItem(workspace, item, back);
        }),
    );
  }

  async function remove(removing: DeskItem[]) {
    const allowed = removing.filter(mayChange);
    if (!allowed.length)
      return setRefused(t("Only its owner can move or delete it."));
    setLeaving(new Set(allowed.map(({ id }) => id)));
    setSelected(new Set());
    const done = await run(async () => {
      for (const item of allowed) await removeItem(workspace, item);
    });
    if (!done) {
      setLeaving(new Set());
      return refresh();
    }
    say(
      allowed.length > 1
        ? t("{count} items are in the trash.", { count: allowed.length })
        : allowed[0].kind === "note"
          ? t("“{name}” is among the archived notes.", {
              name: allowed[0].name,
            })
          : t("“{name}” is in the trash.", { name: allowed[0].name }),
      () =>
        void run(async () => {
          setNote(null);
          for (const item of allowed) await restoreItem(workspace, item);
        }),
    );
  }

  const startFolder = useCallback(
    (cell?: Cell) => {
      if (!storage || !mayAdd) return;
      setSelected(new Set());
      setDraft((now) => now ?? { id: crypto.randomUUID(), cell });
    },
    [storage, mayAdd],
  );
  async function nameFolder(name: string | null) {
    const { id } = draft!;
    if (!name) return setDraft(null);
    const cell = cells.get(id);
    const done = await run(() => createFolder(workspace, id, name, here));
    if (done && cell && free) {
      // Everything keeps the place that it has on screen now.
      const next = Object.fromEntries(cells);
      setArranged(next);
      void savePositions(workspace, place, next).catch(() => undefined);
    }
    setDraft(null);
    if (done) setSelected(new Set([id]));
  }
  async function rename(item: DeskItem, name: string | null) {
    setNaming(null);
    const extension = item.kind === "file" ? extensionOf(item.name) : "";
    if (name && name + extension !== item.name)
      await run(() => renameItem(workspace, item, name), {
        400: msg("This name has characters that a file can’t have."),
      });
    focusIcon(item.id);
  }

  /** Markdown becomes a note to write in. Everything else stays as it is. */
  async function receive(files: File[]) {
    setNote(null);
    const problems: string[] = [];
    let notesMade = 0;
    setSending(files.length);
    for (const file of files) {
      const markdown = notes && /\.(md|markdown)$/i.test(file.name);
      const reason =
        markdown && file.size <= 65536
          ? ""
          : storage
            ? fileProblem(file)
            : t("Here you can only drop Markdown files.");
      if (reason) problems.push(file.name + ": " + reason);
      else
        try {
          if (markdown && file.size <= 65536) {
            await importNote(
              workspace,
              place,
              noteTitle(file.name.replace(/\.[^.]+$/, "")) || t("Untitled"),
              await file.text(),
            );
            notesMade++;
          } else await uploadFile(workspace, place, crypto.randomUUID(), file);
        } catch (reason) {
          const status = (reason as { status?: keyof typeof uploadMessages })
            .status;
          const known: Message | undefined = status && uploadMessages[status];
          problems.push(file.name + ": " + t(known ?? msg("Upload failed.")));
        }
      setSending((count) => count - 1);
    }
    setSending(0);
    refresh();
    setRefused(problems.join(" "));
    if (notesMade)
      setNote({
        text:
          notesMade === 1
            ? t("The Markdown file is now a note.")
            : t("{count} Markdown files are now notes.", { count: notesMade }),
      });
  }

  function openItem(item: DeskItem) {
    if (item.kind === "folder") enter(item.id);
    else open(sheetOf(item));
  }
  const focusIcon = (id: string) =>
    requestAnimationFrame(() =>
      area.current
        ?.querySelector<HTMLElement>(`[data-item="${id}"] > button`)
        ?.focus(),
    );

  // The menus.
  const names = keyNames();
  function destinations(moving: DeskItem[], at: { x: number; y: number }) {
    const ids = new Set(moving.map(({ id }) => id));
    const entries: MenuEntry[] = [
      {
        id: root,
        label: t("Desk"),
        icon: "expand",
        disabled: place === null,
        run: () => void move(moving, null),
      },
    ];
    const add = (parent: string | null, depth: number) => {
      for (const item of itemsIn(desk, parent)) {
        if (item.kind !== "folder" || ids.has(item.id)) continue;
        entries.push({
          id: item.id,
          label: item.name,
          icon: "folder",
          depth,
          disabled: item.id === place || !item.folder.writable,
          run: () => void move(moving, item.id),
        });
        add(item.id, depth + 1);
      }
    };
    add(null, 1);
    setMenu({ label: t("Move to"), at, entries });
  }
  async function makePdf({ id, name }: DeskItem) {
    const made = await run(
      () => makeNotePdf(workspace, { id, title: name }, place),
      uploadMessages,
    );
    if (made) open(made.value.sheet);
  }
  async function pack(on: DeskItem[]) {
    setNote(null);
    const made = await run(() => compress(workspace, on, place), {
      400: msg("There is nothing to pack in what you chose."),
      403: msg("Restricted files stay in restricted folders."),
      413: msg("It’s too much at once, or the workspace has no space left."),
      503: uploadMessages[503],
    });
    if (!made) return;
    setSelected(new Set([made.value.id]));
    say(t("“{name}” is ready.", { name: made.value.filename }));
  }
  async function unpackHere(item: DeskItem & { kind: "file" }) {
    setNote(null);
    const made = await run(
      () => unpack(workspace, item.file.folder_id, item.id),
      {
        400: msg("Nothing in this archive can be kept here."),
        413: uploadMessages[413],
        503: uploadMessages[503],
      },
    );
    if (!made) return;
    setSelected(new Set([made.value.folder_id]));
    say(
      [
        t("“{name}” is unpacked.", { name: item.name }),
        leftOut(made.value.left),
      ].join(" "),
    );
  }
  function itemMenu(on: DeskItem[], at: { x: number; y: number }) {
    const [item] = on;
    const one = on.length === 1;
    const mine = on.some(mayChange);
    setMenu({
      label: one ? item.name : t("{count} items", { count: on.length }),
      at,
      entries: [
        ...(one
          ? [
              {
                id: "open",
                label: t("Open"),
                icon: "expand" as const,
                run: () => openItem(item),
              },
              ...(item.kind === "note" && storage
                ? [
                    {
                      id: "pdf",
                      label: t("Make a PDF to sign"),
                      icon: "sign" as const,
                      run: () => void makePdf(item),
                    },
                  ]
                : []),
              {
                id: "rename",
                label: t("Rename"),
                icon: "edit" as const,
                keys: names.rename,
                apart: true,
                disabled: !mine,
                run: () => setNaming(item.id),
              },
            ]
          : []),
        ...(storage
          ? [
              {
                id: "send",
                label: t("Send to…"),
                icon: "send" as const,
                apart: true,
                // The address of the window has room for this many.
                disabled: on.length > 40,
                run: () => open(sendSheet(on)),
              },
              ...(one && item.kind === "file" && isArchive(item.name)
                ? [
                    {
                      id: "unpack",
                      label: t("Unpack here"),
                      icon: "archive" as const,
                      disabled: !mayAdd || busy,
                      run: () => void unpackHere(item),
                    },
                  ]
                : [
                    {
                      id: "compress",
                      label: one
                        ? t("Compress")
                        : t("Compress {count} items", { count: on.length }),
                      icon: "archive" as const,
                      disabled: !mayAdd || busy,
                      run: () => void pack(on),
                    },
                  ]),
              {
                id: "move",
                label: t("Move to…"),
                icon: "swap" as const,
                disabled: !mine,
                run: () => destinations(on, at),
              },
            ]
          : []),
        ...(one && item.kind === "folder"
          ? [
              {
                id: "share",
                label: item.folder.owned
                  ? t("Who sees it…")
                  : t("About the folder"),
                icon: "globe" as const,
                run: () => open("folder:" + item.id),
              },
            ]
          : []),
        ...(one && item.kind === "file"
          ? [
              {
                id: "download",
                label: t("Download"),
                icon: "download" as const,
                run: () => {
                  const link = document.createElement("a");
                  link.href = `/api/v1/workspaces/${workspace}/storage/folders/${item.file.folder_id}/files/${item.id}`;
                  link.download = item.name;
                  link.click();
                },
              },
            ]
          : []),
        {
          id: "remove",
          label:
            one && item.kind === "note" ? t("Archive") : t("Move to the trash"),
          icon: "remove",
          keys: names.remove,
          apart: true,
          disabled: !mine,
          run: () => void remove(on),
        },
      ],
    });
  }
  const picker = useRef<HTMLInputElement>(null);
  const around = `${here?.project_id ?? ""}/${here?.id ?? ""}`;
  function deskMenu(at: { x: number; y: number }, cell?: Cell) {
    setMenu({
      label: here?.name ?? t("Desk"),
      at,
      entries: [
        ...(storage
          ? [
              {
                id: newFolder,
                label: t("New folder"),
                icon: "folder" as const,
                keys: names.folder,
                disabled: !mayAdd,
                run: () => startFolder(cell),
              },
            ]
          : []),
        ...(notes
          ? [
              {
                id: "note",
                label: t("New document"),
                icon: "plus" as const,
                disabled: !mayAdd,
                run: () => open("note-new:" + around),
              },
            ]
          : []),
        ...(storage
          ? [
              {
                id: "upload",
                label: t("Upload files"),
                icon: "upload" as const,
                disabled: !mayAdd,
                run: () => picker.current?.click(),
              },
            ]
          : []),
        ...(free
          ? (Object.keys(orders) as Order[]).map((order, index) => ({
              id: order,
              label: t(orders[order]),
              icon: "options" as const,
              apart: index === 0,
              disabled: items.length < 2,
              run: () => sort(order),
            }))
          : []),
        ...(here
          ? [
              {
                id: "share",
                label: here.owned ? t("Who sees it…") : t("About the folder"),
                icon: "globe" as const,
                apart: true,
                run: () => open("folder:" + here.id),
              },
            ]
          : []),
      ],
    });
  }

  // Dragging icons, or a frame around them.
  const drag = useRef<Drag | null>(null);
  const [shown, setShown] = useState<Drag | null>(null);
  const swallow = useRef(false);
  const targetAt = (x: number, y: number, ids: string[]) => {
    const found = document
      .elementsFromPoint(x, y)
      .map((element) => element.closest<HTMLElement>("[data-drop]"))
      .find((element) => element && !ids.includes(element.dataset.drop!));
    return found?.dataset.drop ?? null;
  };
  function press(event: React.PointerEvent<HTMLElement>) {
    swallow.current = false;
    // Fingers scroll the desk, and the menu of an icon moves it.
    if (event.button || event.pointerType === "touch") return;
    const target = event.target as HTMLElement;
    if (target.closest("input, .desk-more")) return;
    const id = target.closest<HTMLElement>("[data-item]")?.dataset.item ?? null;
    const adding = event.shiftKey || event.metaKey || event.ctrlKey;
    const ids = !id ? [] : selected.has(id) ? [...selected] : [id];
    drag.current = {
      id,
      ids,
      x: event.clientX,
      y: event.clientY,
      dx: 0,
      dy: 0,
      active: false,
      over: null,
      kept: adding ? selected : new Set(),
    };
  }
  function follow(event: React.PointerEvent<HTMLElement>) {
    const from = drag.current;
    if (!from) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (!from.active) {
      if (Math.hypot(dx, dy) < slack) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      if (from.id) setSelected(new Set(from.ids));
    }
    drag.current = {
      ...from,
      dx,
      dy,
      active: true,
      over: from.id ? targetAt(event.clientX, event.clientY, from.ids) : null,
    };
    setShown(drag.current);
    if (from.id) return;
    const box = area.current!.getBoundingClientRect();
    const [left, right] = [from.x, event.clientX].sort((a, b) => a - b);
    const [top, bottom] = [from.y, event.clientY].sort((a, b) => a - b);
    const caught = [...cells].filter(([, [column, row]]) => {
      const x = box.left + column * step;
      const y = box.top + row * cellHeight;
      return (
        x + 20 < right &&
        x + step - 20 > left &&
        y + 10 < bottom &&
        y + cellHeight - 20 > top
      );
    });
    setSelected(new Set([...from.kept, ...caught.map(([id]) => id)]));
  }
  function release() {
    const done = drag.current;
    drag.current = null;
    setShown(null);
    if (!done?.active) return;
    swallow.current = true;
    if (!done.id) return;
    const moving = done.ids.flatMap((id) => byId.get(id) ?? []);
    if (done.over === trash) return void remove(moving);
    if (done.over) {
      const target = done.over === root ? null : done.over;
      if (target !== place) void move(moving, target);
      return;
    }
    if (!free) return;
    arrange(
      dropIcons(
        cells,
        new Map(
          done.ids.map((id) => {
            const [column, row] = cells.get(id)!;
            return [
              id,
              [
                Math.round(column + done.dx / step),
                Math.round(row + done.dy / cellHeight),
              ],
            ];
          }),
        ),
        columns,
      ),
    );
  }

  function choose(event: React.MouseEvent, item: DeskItem) {
    // Keyboards and fingers open at once. A mouse selects, then opens.
    const touch = !matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (event.detail === 0 || touch) return openItem(item);
    // Safari leaves the focus behind when a button is clicked. Enter needs it.
    (event.currentTarget as HTMLElement).focus();
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      const next = new Set(selected);
      if (!next.delete(item.id)) next.add(item.id);
      return setSelected(next);
    }
    setSelected(new Set([item.id]));
  }

  // The keys work on the whole screen, unless something else has the focus.
  const latest = useRef({ chosen, move, remove, startFolder, cells, items });
  useLayoutEffect(() => {
    latest.current = { chosen, move, remove, startFolder, cells, items };
  });
  const parent = path.at(-2)?.id ?? null;
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (
        event.defaultPrevented ||
        target.closest("input, textarea, select, [contenteditable], .sheet") ||
        document.querySelector(":popover-open, dialog[open]")
      )
        return;
      const { chosen, remove, startFolder, cells, items } = latest.current;
      const command = event.metaKey || event.ctrlKey;
      // Browsers keep Command N for their windows, so Option N works as well.
      if (event.code === "KeyN" && (command || event.altKey) && !event.shiftKey)
        startFolder();
      else if (
        chosen.length &&
        (event.key === "Delete" || (event.key === "Backspace" && command))
      )
        void remove(chosen);
      else if (
        event.key === "F2" &&
        chosen.length === 1 &&
        mayChange(chosen[0])
      )
        setNaming(chosen[0].id);
      else if (command && event.key === "a")
        setSelected(new Set(items.map(({ id }) => id)));
      else if (command && event.key === "ArrowUp" && place) enter(parent);
      else if (event.key === "Escape" && chosen.length) setSelected(new Set());
      else {
        const steps: Record<string, Cell> = {
          ArrowRight: [1, 0],
          ArrowLeft: [-1, 0],
          ArrowDown: [0, 1],
          ArrowUp: [0, -1],
        };
        const direction = steps[event.key];
        if (!direction || command) return;
        const now =
          target.closest<HTMLElement>("[data-item]")?.dataset.item ??
          chosen[0]?.id;
        const next = now ? neighbour(cells, now, direction) : items[0]?.id;
        if (!next) return;
        setSelected(new Set([next]));
        focusIcon(next);
      }
      event.preventDefault();
    }
    // Before the shelf, whose Escape would close a sheet.
    document.addEventListener("keydown", keys, true);
    return () => document.removeEventListener("keydown", keys, true);
  }, [enter, parent, place]);

  const dropped = (id: string) => (shown?.over === id ? "" : undefined);
  const trail: [string, string | null, DeskFolder | null][] = [
    [t("Desk"), null, null],
    ...path.map((folder): [string, string, DeskFolder] => [
      folder.name,
      folder.id,
      folder,
    ]),
  ];
  return (
    <div className="desk">
      <div className="desk-bar">
        <IconButton
          icon="back"
          bare={false}
          label={
            here
              ? t("Back to {title}", {
                  title: path.at(-2)?.name ?? t("Desk"),
                })
              : t("Back")
          }
          disabled={!here}
          onClick={() => enter(parent)}
        />
        <nav aria-label={t("Where you are")}>
          <ol>
            {trail.map(([name, id]) => (
              <li key={id ?? root}>
                <button
                  type="button"
                  data-drop={id ?? root}
                  data-over={dropped(id ?? root)}
                  aria-current={id === place ? "page" : undefined}
                  onClick={() => enter(id)}
                >
                  {name}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        {chosen.length > 0 && (
          <div className="desk-chosen">
            <span role="status">
              {chosen.length === 1
                ? chosen[0].name
                : t("{count} chosen", { count: chosen.length })}
            </span>
            <IconButton
              icon="more"
              label={t("Actions")}
              aria-haspopup="menu"
              onClick={({ currentTarget }) => {
                const { left, bottom } = currentTarget.getBoundingClientRect();
                itemMenu(chosen, { x: left, y: bottom + 6 });
              }}
            />
          </div>
        )}
        {children}
        {storage && (
          <button
            type="button"
            className="desk-trash"
            data-opens="transfers:"
            onClick={() => open("transfers:")}
          >
            <Icon name="swap" />
            <span>{t("Sent and received")}</span>
            {received > 0 && (
              <span className="unread">
                {received}
                <span className="visually-hidden"> {t("to accept")}</span>
              </span>
            )}
          </button>
        )}
        {storage && (
          <button
            type="button"
            className="desk-trash"
            data-drop={trash}
            data-over={dropped(trash)}
            onClick={openTrash}
          >
            <Icon name="remove" />
            <span>{t("Trash")}</span>
          </button>
        )}
      </div>
      <div
        className="desk-surface"
        data-incoming={incoming || undefined}
        data-dragging={(shown?.id && "") ?? undefined}
        onPointerDown={press}
        onPointerMove={follow}
        onPointerUp={release}
        onPointerCancel={() => {
          drag.current = null;
          setShown(null);
        }}
        onClickCapture={(event) => {
          if (!swallow.current) return;
          swallow.current = false;
          event.stopPropagation();
          event.preventDefault();
        }}
        onClick={({ target }) => {
          if (!(target as HTMLElement).closest("[data-item]"))
            setSelected(new Set());
        }}
        onContextMenu={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("input")) return;
          event.preventDefault();
          const id = target.closest<HTMLElement>("[data-item]")?.dataset.item;
          const item = byId.get(id ?? "");
          const box = (id ? target : area.current!).getBoundingClientRect();
          // The menu key gives no place, so the menu opens on the icon.
          const at = event.clientX
            ? { x: event.clientX, y: event.clientY }
            : { x: box.left + 40, y: box.top + 40 };
          if (!item)
            return deskMenu(at, [
              Math.min(columns - 1, Math.floor((at.x - box.left) / step)),
              Math.max(0, Math.floor((at.y - box.top) / cellHeight)),
            ]);
          if (selected.has(item.id)) return itemMenu(chosen, at);
          setSelected(new Set([item.id]));
          itemMenu([item], at);
        }}
        onDragOver={(event) => {
          if (!mayAdd || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setIncoming(true);
        }}
        onDragLeave={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget as Node | null))
            setIncoming(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setIncoming(false);
          const files = [...event.dataTransfer.files];
          if (mayAdd && files.length) void receive(files);
        }}
      >
        <div ref={area} className="desk-area">
          <ul
            aria-label={
              here
                ? t("What is in {folder}", { folder: here.name })
                : t("What is on the desk")
            }
            style={{ height: rows * cellHeight }}
          >
            {width > 0 &&
              items.map((item) => {
                const [column, row] = cells.get(item.id)!;
                const dragged = shown?.id && shown.ids.includes(item.id);
                return (
                  <li
                    key={item.id}
                    data-item={item.id}
                    data-kind={item.kind}
                    data-selected={selected.has(item.id) || undefined}
                    data-dragged={dragged || undefined}
                    data-drop={
                      item.kind === "folder" && item.folder.writable
                        ? item.id
                        : undefined
                    }
                    data-over={dropped(item.id)}
                    style={{
                      width: step,
                      height: cellHeight,
                      transform: `translate(${column * step + (dragged ? shown.dx : 0)}px, ${row * cellHeight + (dragged ? shown.dy : 0)}px)`,
                    }}
                  >
                    {naming === item.id ? (
                      <div className="desk-icon">
                        <ItemPicture item={item} />
                        <NameField
                          label={t("New name")}
                          value={
                            item.kind === "file"
                              ? item.name.slice(
                                  0,
                                  -extensionOf(item.name).length || undefined,
                                )
                              : item.name
                          }
                          maxLength={item.kind === "note" ? 160 : 100}
                          done={(name) => void rename(item, name)}
                        />
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="desk-icon"
                          data-opens={sheetOf(item)}
                          aria-current={selected.has(item.id) || undefined}
                          title={item.name}
                          onClick={(event) => choose(event, item)}
                          onDoubleClick={() => openItem(item)}
                        >
                          <ItemPicture item={item} />
                          <ItemName item={item} />
                        </button>
                        <button
                          type="button"
                          className="desk-more"
                          aria-label={t("Actions for {name}", {
                            name: item.name,
                          })}
                          aria-haspopup="menu"
                          onClick={({ currentTarget }) => {
                            const { left, bottom } =
                              currentTarget.getBoundingClientRect();
                            setSelected(new Set([item.id]));
                            itemMenu([item], { x: left, y: bottom + 4 });
                          }}
                        >
                          <Icon name="more" size={16} />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            {draft && cells.has(draft.id) && (
              <li
                data-item={draft.id}
                data-kind="folder"
                data-selected=""
                style={{
                  width: step,
                  height: cellHeight,
                  transform: `translate(${cells.get(draft.id)![0] * step}px, ${cells.get(draft.id)![1] * cellHeight}px)`,
                }}
              >
                <div className="desk-icon">
                  <ItemPicture item={emptyFolder(draft.id, here)} />
                  <NameField
                    label={t("Name of the new folder")}
                    value={t("New folder")}
                    maxLength={100}
                    done={(name) => void nameFolder(name)}
                  />
                </div>
              </li>
            )}
          </ul>
          {items.length === 0 && !draft && (
            <div className="empty">
              <AreaObject name="documents" />
              <p>
                {here
                  ? t(
                      "The folder is empty. Drop files here, or use the right button.",
                    )
                  : t(
                      "Your desk is empty. Drop files here, or use the right button.",
                    )}
              </p>
            </div>
          )}
          {shown && !shown.id && <Frame area={area.current!} drag={shown} />}
        </div>
        {incoming && (
          <p className="desk-incoming">{t("Drop to add it here")}</p>
        )}
      </div>
      {desk.partial && (
        <p className="quiet">
          {t(
            "Only the latest 2000 documents are here. Search finds the others.",
          )}
        </p>
      )}
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        aria-label={t("Files for this place")}
        accept={storage ? ".markdown," + acceptedFiles : ".md,.markdown"}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) void receive(files);
        }}
      />
      <Problem>{refused || problem}</Problem>
      {(note || sending > 0 || busy) && (
        <p className="undo-note" role="status">
          <span>
            {sending
              ? t("Checking and uploading: {count} left", { count: sending })
              : note
                ? note.text
                : t("One moment…")}
          </span>
          {!sending && note?.undo && (
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={note.undo}
            >
              {t("Undo")}
            </button>
          )}
        </p>
      )}
      {menu && <DeskMenu {...menu} close={() => setMenu(null)} />}
    </div>
  );
}

const nowhere: Positions = {};

const emptyFolder = (id: string, around: DeskFolder | null): DeskItem => ({
  kind: "folder",
  id,
  name: "",
  at: "",
  count: 0,
  folder: {
    id,
    name: "",
    parent_id: around?.id ?? null,
    desk: false,
    scope: around?.scope ?? "personal",
    project_id: around?.project_id ?? null,
    access_mode: "read",
    revision: 0,
    classification: "internal",
    owned: true,
    writable: true,
    owner: "",
  },
});

/** The frame that selects what it touches. */
function Frame({ area, drag }: { area: HTMLElement; drag: Drag }) {
  const box = area.getBoundingClientRect();
  return (
    <span
      className="desk-frame"
      aria-hidden="true"
      style={{
        left: Math.min(drag.x, drag.x + drag.dx) - box.left,
        top: Math.min(drag.y, drag.y + drag.dy) - box.top,
        width: Math.abs(drag.dx),
        height: Math.abs(drag.dy),
      }}
    />
  );
}
