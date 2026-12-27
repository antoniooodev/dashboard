"use client";

import { useState, type ReactNode } from "react";
import { type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { FileMark } from "../form-parts";
import { Icon } from "../icons";
import { PassingReader } from "../reader/reader";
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

/** A file of a message, which opens over the conversation. */
function OpenFile({
  file,
  thread,
  seq,
  className,
  children,
}: {
  file: FileItem;
  thread: string;
  seq: number;
  className?: string;
  children: ReactNode;
}) {
  const { id } = useWorkspace();
  const [shown, setShown] = useState(false);
  const address = fileAddress(id, thread, seq, file.id);
  return (
    <>
      <button
        type="button"
        className={className}
        data-color="none"
        onClick={() => setShown(true)}
      >
        {children}
      </button>
      {shown && (
        <PassingReader
          name={file.name}
          place={t("From a message")}
          load={async () => {
            const response = await fetch(address, { cache: "no-store" });
            if (!response.ok) throw new Error(String(response.status));
            return response.arrayBuffer();
          }}
          download={address}
          close={() => setShown(false)}
        />
      )}
    </>
  );
}

export function FileCard(props: {
  file: FileItem;
  thread: string;
  seq: number;
}) {
  return (
    <OpenFile className="card" {...props}>
      <FileMark name={props.file.name} />
      <span>
        <strong>{props.file.name}</strong>
        <span>{t("Open the file")}</span>
      </span>
      <Icon name="expand" size={18} />
    </OpenFile>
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
  const { today, zone, open } = useWorkspace();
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
                <OpenFile file={file} thread={thread} seq={file.seq}>
                  <FileMark name={file.name} />
                  <strong>{file.name}</strong>
                </OpenFile>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
