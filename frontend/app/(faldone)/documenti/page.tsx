"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { localEventDay, request } from "../../model";
import { useAttention } from "../attention";
import type { Note } from "../note/model";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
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
import {
  useAction,
  useReceipt,
  useResource,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import type { Directory } from "./files";
import { FolderSheet } from "./folder-sheet";
import { Library } from "./library";
import { UploadSheet } from "./upload-sheet";

export type Kind = "" | "note" | "file";
export interface Address {
  /** "all", "favorites", "archive", "trash", "project:<id>" or "folder:<id>". */
  place: string;
  kind: Kind;
  query: string;
}

/** The address holds the place, the search and the open sheets. */
function useDocumentsAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: Partial<Address> & { workspace?: string; sheets?: string[] },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      const { workspace, sheets, ...fields } = change;
      if (workspace) next.set("w", workspace);
      for (const [key, value] of Object.entries({
        place: fields.place,
        kind: fields.kind,
        q: fields.query,
      })) {
        if (value === undefined) continue;
        if (value && value !== "all") next.set(key, value);
        else next.delete(key);
      }
      if (sheets) {
        next.delete("sheet");
        for (const sheet of sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const kind = parameters.get("kind");
  return {
    workspace: parameters.get("w"),
    place: parameters.get("place") ?? "all",
    kind: (kind === "note" || kind === "file" ? kind : "") as Kind,
    query: (parameters.get("q") ?? "").slice(0, 160),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function DocumentsPage() {
  const { workspace: wanted, ...address } = useDocumentsAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) =>
      go({ workspace, place: "all", query: "", sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="i documenti">
      {(session) => (
        <Documents key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Documents({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useDocumentsAddress>, "workspace">;
}) {
  const { place, kind, query, sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  const { modules } = overview;
  const directory = useResource<Directory>(
    modules.storage ? `workspaces/${workspace}/storage/folders` : null,
    revision,
  );
  const creation = useAction(refresh);
  const receipt = useReceipt();
  const zone = profile.timezone;
  const projects = new Map(
    overview.projects.map((project) => [project.id, project]),
  );
  const [placeKind, placeId] = splitSheet(place);
  const folder = directory.data?.folders.find(
    ({ id }) => placeKind === "folder" && id === placeId,
  );
  const project = projects.get(
    placeKind === "project" ? placeId : (folder?.project_id ?? ""),
  );
  const color = project?.color ?? "none";
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

  async function createNote(path: string, body: object) {
    const text = JSON.stringify(body);
    const created = await creation.run(
      () =>
        request<Note>(`workspaces/${workspace}/notes${path}`, {
          method: "POST",
          headers: receipt(text),
          body: text,
        }),
      { 400: "Il file non contiene un testo Markdown che si può importare." },
    );
    if (!created) return;
    // The next new note must not repeat this request.
    receipt("");
    open("note:" + created.value.id);
  }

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
  function content(sheet: string, index: number) {
    const [type, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const finish = (next?: string) =>
      go(
        { sheets: [...sheets.slice(0, index), ...(next ? [next] : [])] },
        true,
      );
    if (type === "upload")
      return <UploadSheet folder={id} directory={directory.data} />;
    if (type === "folder")
      return (
        <FolderSheet
          key={id}
          id={id}
          project={placeKind === "project" ? placeId : ""}
          directory={directory.data}
          created={(folderId) => {
            go({ place: "folder:" + folderId, query: "" });
            finish();
          }}
        />
      );
    return <ResourceSheet kind={type} id={id} project={project} />;
  }
  const spine = sheets.length > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Documenti" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Documenti" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel library"
              aria-label="Documenti"
              data-color={color}
              data-spine={spine || undefined}
            >
              {spine ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">Documenti</span>
                </button>
              ) : !modules.notes && !modules.storage ? (
                <p className="project-wait">
                  Note e file non sono attivi in questo workspace.
                </p>
              ) : (
                <Library
                  address={{ place, kind, query }}
                  go={go}
                  directory={directory}
                  folder={folder}
                  stale={stale}
                  create={(template) =>
                    void createNote("", {
                      parent_id: null,
                      title: template?.title ?? "Senza titolo",
                      ...(template?.blocks
                        ? { blocks: template.blocks }
                        : { content: template?.content ?? "", blocks: null }),
                      tags: template?.tags ?? [],
                    })
                  }
                  importNote={(title, markdown) =>
                    void createNote("/import", { title, markdown })
                  }
                  busy={creation.busy}
                  problem={creation.problem}
                />
              )}
            </section>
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
