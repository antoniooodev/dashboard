"use client";

import { type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { FileMark } from "../form-parts";
import { Icon } from "../icons";
import { useWorkspace } from "../workspace";
import {
  fileAddress,
  linkAreas,
  linkDetail,
  linkLabels,
  linkSheet,
  type FileItem,
  type LinkedItem,
  type LinkKind,
  type Resources,
} from "./chat";

/** The solid of the project, or the object of the area it comes from. */
function LinkPicture({ item }: { item: LinkedItem }) {
  const project = useWorkspace().projects.get(item.project_id ?? "");
  return project ? (
    <ProjectSolid project={project} />
  ) : (
    <AreaObject name={linkAreas[item.kind]} />
  );
}

export function LinkCard({ item }: { item: LinkedItem }) {
  const { projects, today, zone, open } = useWorkspace();
  const sheet = linkSheet(item);
  return (
    <button
      type="button"
      className="card"
      data-color={projects.get(item.project_id ?? "")?.color ?? "none"}
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      <LinkPicture item={item} />
      <span>
        <strong>{item.title}</strong>
        <span>
          {[t(linkLabels[item.kind]), linkDetail(item, today, zone)]
            .filter(Boolean)
            .join(", ")}
        </span>
      </span>
      <Icon name="forward" size={18} />
    </button>
  );
}

export function FileCard({
  file,
  thread,
  seq,
}: {
  file: FileItem;
  thread: string;
  seq: number;
}) {
  const { id } = useWorkspace();
  return (
    <a
      className="card"
      data-color="none"
      href={fileAddress(id, thread, seq, file.id)}
      download
    >
      <FileMark name={file.name} />
      <span>
        <strong>{file.name}</strong>
        <span>{t("Download the file")}</span>
      </span>
      <Icon name="download" size={18} />
    </a>
  );
}

const groups: [LinkKind, Message][] = [
  ["task", msg("Tasks")],
  ["meeting", msg("Meetings")],
  ["note", msg("Notes")],
];

/** Everything linked or attached in the conversation, gathered by kind. */
export function ResourceList({
  resources,
  thread,
}: {
  resources: Resources | undefined;
  thread: string;
}) {
  const { id, today, zone, open } = useWorkspace();
  if (!resources)
    return (
      <p role="status" className="loading">
        {t("Loading…")}
      </p>
    );
  const { links, files } = resources;
  if (!links.length && !files.length)
    return (
      <p className="quiet">
        {t(
          "Nothing yet. Link tasks, notes, meetings and files while you write: they’re collected here.",
        )}
      </p>
    );
  return (
    <>
      {groups.map(([kind, label]) => {
        const items = links.filter((item) => item.kind === kind);
        return (
          items.length > 0 && (
            <section key={kind} className="gathered">
              <h3>
                {t(label)} <span>{items.length}</span>
              </h3>
              <ul>
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-opens={linkSheet(item)}
                      onClick={() => open(linkSheet(item))}
                    >
                      <LinkPicture item={item} />
                      <span>
                        <strong>{item.title}</strong>
                        <span className="quiet">
                          {linkDetail(item, today, zone)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        );
      })}
      {files.length > 0 && (
        <section className="gathered">
          <h3>
            {t("Files")} <span>{files.length}</span>
          </h3>
          <ul>
            {files.map((file) => (
              <li key={file.id}>
                <a href={fileAddress(id, thread, file.seq, file.id)} download>
                  <FileMark name={file.name} />
                  <strong>{file.name}</strong>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
