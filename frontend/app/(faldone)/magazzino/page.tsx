"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { localEventDay } from "../../model";
import { lowered, msg, t, type Message } from "../../text";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { AreaPanel, ScreenHead } from "../screen-head";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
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
  amount,
  plural,
  stockSheet,
  useRights,
  useStock,
  type WarehouseOverview,
  type WarehouseSection,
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
  "": msg("Items"),
  posti: msg("Locations"),
  movimenti: msg("Movements"),
  ordini: msg("Orders"),
  conte: msg("Counts"),
} as const satisfies Record<WarehouseSection, Message>;

/** What each section holds now, so the reader knows before going there. */
const figures: Record<
  WarehouseSection,
  (overview: WarehouseOverview) => string
> = {
  "": ({ articles }) => amount(articles),
  posti: ({ places, occupied }) =>
    t("{count} free", { count: places - occupied }),
  movimenti: ({ moved }) => t("{count} in 7 days", { count: moved }),
  ordini: ({ arriving }) => t("{count} arriving", { count: arriving }),
  conte: ({ reviews }) =>
    reviews
      ? t("{count} to decide", { count: reviews })
      : t("nothing to decide"),
};

interface Change extends Partial<MovementFilters> {
  workspace?: string;
  section?: WarehouseSection;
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
    section: (section in sections ? section : "") as WarehouseSection,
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
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject={t("the warehouse")}
    >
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
  const [areas, setAreas] = useAreas();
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
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="warehouse" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="warehouse" />
        ) : (
          <main className="shelf">
            <AreaPanel label={t("Warehouse")}>
              {overview.warehouseLevel ? (
                <Section address={address} stale={stale} />
              ) : (
                <ScreenHead
                  object="warehouse"
                  title={t("Warehouse")}
                  summary={t("The warehouse isn’t active in this workspace.")}
                />
              )}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        }
      </div>
    </ScreenProvider>
  );
}

function Section({ address, stale }: { address: Address; stale: boolean }) {
  const { refresh, open } = useWorkspace();
  const { go, query, filters, sheets } = address;
  const { moves, manages } = useRights();
  const { data } = useStock<WarehouseOverview>("", true);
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
    WarehouseSection,
    { title: string; summary?: string; actions?: React.ReactNode }
  > = {
    "": {
      title: t("Warehouse"),
      summary:
        data &&
        `${plural(data.articles, t("item"), t("items"))}, ${plural(data.occupied, t("location in use"), t("locations in use"))}`,
      actions: manages && action(t("New item"), "article-new:"),
    },
    posti: {
      title: t("Locations"),
      summary:
        data &&
        `${plural(data.places, t("location"), t("locations"))}, ${plural(data.places - data.occupied, t("free"), t("free::locations"))}`,
      actions: manages && action(t("New location"), "stock-place-new:"),
    },
    movimenti: {
      title: t("Movements"),
      summary: t("Who moved what, and why"),
      actions: (
        <>
          <a
            className="button"
            href={file}
            download={lowered(t("Movements")) + ".csv"}
          >
            <Icon name="download" size={18} />
            {t("Download CSV")}
          </a>
          {moves && action(t("Record"), stockSheet("out"))}
        </>
      ),
    },
    ordini: {
      title: t("Orders"),
      summary: t("What is running out and what is arriving"),
      actions: manages && action(t("New order"), "stock-order-new:"),
    },
    conte: {
      title: t("Counts"),
      summary: t("One shelf at a time, without closing the warehouse"),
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
          className="ledger-tabs"
          aria-label={t("Warehouse sections")}
        >
          {(Object.keys(sections) as WarehouseSection[])
            .filter((name) => moves || (name !== "ordini" && name !== "conte"))
            .map((name) => (
              <button
                key={name}
                type="button"
                aria-current={name === section ? "page" : undefined}
                data-waits={
                  (name === "conte" && data && data.reviews > 0) || undefined
                }
                onClick={() =>
                  // The text belongs to the two sections that search.
                  go({
                    section: name,
                    ...(name && name !== "posti" && { query: "" }),
                  })
                }
              >
                <span>{t(sections[name])}</span>
                {data && <span>{figures[name](data)}</span>}
              </button>
            ))}
        </nav>
        {stale && <Stale retry={refresh} />}
        {section === "" && (
          <Articles
            {...search}
            overview={data}
            show={(name) => go({ section: name, query: "" })}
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
