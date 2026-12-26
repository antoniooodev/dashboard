"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localEventDay } from "../../model";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail } from "../rail";
import { AreaPanel, ScreenHead } from "../screen-head";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { useTypedQuery } from "../typed-query";
import {
  ScreenProvider,
  useWorkspace,
  type WorkspaceContext,
} from "../workspace";
import { Articles } from "./articles";
import { CountsSection } from "./counts";
import {
  plural,
  stockSheet,
  useRights,
  useStock,
  type WarehouseOverview,
} from "./model";
import {
  movementGroups,
  Movements,
  useMovementFile,
  type MovementFilters,
  type MovementGroup,
} from "./movements";
import { OrdersSection } from "./orders";
import { Shelves } from "./shelves";

const sections = {
  "": "Articoli",
  posti: "Posti",
  movimenti: "Movimenti",
  ordini: "Ordini",
  conte: "Conte",
} as const;
type Section = keyof typeof sections;

interface Change extends Partial<MovementFilters> {
  workspace?: string;
  section?: Section;
  query?: string;
  sheets?: string[];
}

/** The address holds the section, the search, the filters and the open sheets. */
function useWarehouseAddress() {
  const parameters = useSearchParams();
  const go = useCallback((change: Change, replace = false) => {
    const next = new URLSearchParams(location.search);
    if (change.workspace) next.set("w", change.workspace);
    for (const [key, value] of Object.entries({
      section: change.section,
      q: change.query,
      kind: change.kind,
      person: change.person,
      days: change.days,
    })) {
      if (value) next.set(key, value);
      else if (value === "") next.delete(key);
    }
    // Every day is the exception, so the address says it.
    if (change.days === "") next.set("days", "all");
    if (change.sheets) {
      next.delete("sheet");
      for (const sheet of change.sheets) next.append("sheet", sheet);
    }
    const url = "?" + next;
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }, []);
  const section = parameters.get("section") ?? "";
  const kind = parameters.get("kind") ?? "";
  const days = parameters.get("days") ?? "30";
  return {
    workspace: parameters.get("w"),
    section: (section in sections ? section : "") as Section,
    query: (parameters.get("q") ?? "").slice(0, 160),
    filters: {
      kind: (kind in movementGroups ? kind : "") as MovementGroup,
      person: parameters.get("person") ?? "",
      days: /^\d{1,3}$/.test(days) ? days : "",
    },
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}
type Address = Omit<ReturnType<typeof useWarehouseAddress>, "workspace">;

export default function WarehousePage() {
  const { workspace: wanted, ...address } = useWarehouseAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) =>
      go({ workspace, query: "", kind: "", person: "", sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="il magazzino">
      {(session) => (
        <Warehouse key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Warehouse({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & { address: Address }) {
  const { sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today: localEventDay(new Date().toISOString(), zone),
    revision,
    refresh,
    open,
  };
  const content = (sheet: string, index: number) => {
    const [kind, id] = splitSheet(sheet);
    return (
      <ResourceSheet
        kind={kind}
        id={id}
        // A finished form must not come back with the Back button.
        created={(next) =>
          go({ sheets: [...sheets.slice(0, index), next] }, true)
        }
      />
    );
  };
  const spine = sheets.length > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Magazzino" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Magazzino" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <AreaPanel
              label="Magazzino"
              object="warehouse"
              spine={spine}
              reopen={() => keep(0)}
            >
              {overview.warehouseLevel ? (
                <Section address={address} stale={stale} />
              ) : (
                <ScreenHead
                  object="warehouse"
                  title="Magazzino"
                  summary="Il magazzino non è attivo in questo workspace."
                />
              )}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || sheets.length === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </ScreenProvider>
  );
}

function Section({ address, stale }: { address: Address; stale: boolean }) {
  const { refresh, open } = useWorkspace();
  const { go, query, filters, sheets } = address;
  const { moves, manages } = useRights();
  const { data } = useStock<WarehouseOverview>("");
  const [text, setText] = useTypedQuery(query, (next) =>
    go({ query: next }, true),
  );
  const file = useMovementFile(filters);
  // Orders and counts are work. A lost right must not leave an empty screen.
  const section =
    !moves && (address.section === "ordini" || address.section === "conte")
      ? ""
      : address.section;
  // On a phone the current section can be out of the visible part of the bar.
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const current = bar.current?.querySelector("[aria-current]");
    if (!bar.current || !current) return;
    const around = bar.current.getBoundingClientRect();
    const { left, width } = current.getBoundingClientRect();
    // Only the bar moves. scrollIntoView would also move the panel around it.
    bar.current.scrollLeft += left - around.left - (around.width - width) / 2;
  }, [section, data?.reviews]);
  const action = (label: string, sheet: string) => (
    <button
      type="button"
      className="button primary"
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      <Icon name="plus" size={18} />
      {label}
    </button>
  );
  const heads: Record<
    Section,
    { title: string; summary?: string; actions?: React.ReactNode }
  > = {
    "": {
      title: "Magazzino",
      summary:
        data &&
        `${plural(data.articles, "articolo", "articoli")}, ${plural(data.occupied, "posto occupato", "posti occupati")}`,
      actions: manages && action("Nuovo articolo", "article-new:"),
    },
    posti: {
      title: "Posti",
      summary:
        data &&
        `${plural(data.places, "posto", "posti")}, ${plural(data.places - data.occupied, "libero", "liberi")}`,
      actions: manages && action("Nuovo posto", "stock-place-new:"),
    },
    movimenti: {
      title: "Movimenti",
      summary: "Chi ha mosso che cosa, e perché",
      actions: (
        <>
          <a className="button" href={file} download="movimenti.csv">
            <Icon name="download" size={18} />
            Scarica CSV
          </a>
          {moves && action("Registra", stockSheet("out"))}
        </>
      ),
    },
    ordini: {
      title: "Ordini",
      summary: "Che cosa sta per finire e che cosa arriva",
      actions: manages && action("Nuovo ordine", "stock-order-new:"),
    },
    conte: {
      title: "Conte",
      summary: "Uno scaffale alla volta, senza chiudere il magazzino",
    },
  };
  const { title, summary, actions } = heads[section];
  const search = { query, text, setText, current: sheets[0] };
  return (
    <>
      <ScreenHead object="warehouse" title={title} summary={summary}>
        {actions}
      </ScreenHead>
      <div className="screen-body stock">
        <nav
          ref={bar}
          className="choices track"
          aria-label="Sezioni del magazzino"
        >
          {(Object.keys(sections) as Section[])
            .filter((name) => moves || (name !== "ordini" && name !== "conte"))
            .map((name) => (
              <button
                key={name}
                type="button"
                aria-current={name === section ? "page" : undefined}
                onClick={() =>
                  // The text belongs to the two sections that search.
                  go({
                    section: name,
                    ...(name && name !== "posti" && { query: "" }),
                  })
                }
              >
                {sections[name]}
                {name === "conte" && data && data.reviews > 0 && (
                  <span className="ledger-count">
                    {data.reviews}
                    <span className="visually-hidden"> da decidere</span>
                  </span>
                )}
              </button>
            ))}
        </nav>
        {stale && <Stale retry={refresh} />}
        {section === "" && (
          <Articles
            {...search}
            overview={data}
            show={() => go({ section: "ordini", query: "" })}
          />
        )}
        {section === "posti" && <Shelves {...search} />}
        {section === "movimenti" && (
          <Movements filters={filters} apply={(change) => go(change)} />
        )}
        {section === "ordini" && <OrdersSection />}
        {section === "conte" && <CountsSection />}
      </div>
    </>
  );
}
