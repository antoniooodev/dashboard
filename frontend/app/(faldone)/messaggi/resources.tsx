"use client";

import { useWorkspace } from "../workspace";
import {
  fileAddress,
  linkDetail,
  linkLabels,
  linkSheet,
  type FileItem,
  type LinkedItem,
  type LinkKind,
  type Resources,
} from "./chat";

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
      <span className="card-kind">{linkLabels[item.kind]}</span>
      <span className="card-body">
        <strong>{item.title}</strong>
        <span>{linkDetail(item, today, zone)}</span>
      </span>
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
      <span className="card-kind">File</span>
      <span className="card-body">
        <strong>{file.name}</strong>
        <span>Scarica</span>
      </span>
    </a>
  );
}

const groups: [LinkKind, string][] = [
  ["task", "Attività"],
  ["meeting", "Riunioni"],
  ["note", "Note"],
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
  if (!resources) return <p role="status">Carico…</p>;
  const { links, files } = resources;
  if (!links.length && !files.length)
    return (
      <p className="quiet">
        Ancora niente. Collega attività, note, riunioni e file mentre scrivi:
        restano raccolti qui.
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
                {label} <span>{items.length}</span>
              </h3>
              <ul>
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-opens={linkSheet(item)}
                      onClick={() => open(linkSheet(item))}
                    >
                      <strong>{item.title}</strong>
                      <span className="quiet">
                        {linkDetail(item, today, zone)}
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
            File <span>{files.length}</span>
          </h3>
          <ul>
            {files.map((file) => (
              <li key={file.id}>
                <a href={fileAddress(id, thread, file.seq, file.id)} download>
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
