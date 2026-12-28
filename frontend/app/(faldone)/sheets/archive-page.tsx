"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { sizeLabel, type StoredFile } from "../documenti/files";
import { leftOut, sendSheet, unpack } from "../documenti/transfers";
import { FileMark, IconButton } from "../form-parts";
import { Icon } from "../icons";
import { ReaderWindow } from "../reader/reader";
import { Problem, SheetStatus, useSheetFrame } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import type { ProjectLook } from "../art";

interface Entry {
  name: string;
  size: number;
}

/** What a ZIP archive holds, before anything of it is unpacked. */
export function ArchivePage({
  file,
  folder,
  place,
  writable,
  project,
}: {
  file: StoredFile;
  folder: string;
  place: string;
  writable: boolean;
  project?: ProjectLook;
}) {
  const { id: workspace, refresh, open } = useWorkspace();
  const { close } = useSheetFrame();
  const router = useRouter();
  const path = `workspaces/${workspace}/storage/folders/${folder}/files/${file.id}`;
  const { data, error, retry } = useResource<{ items: Entry[] }>(
    path + "/contents",
    file.file_revision,
  );
  const { run, busy, problem } = useAction(refresh);
  const [done, setDone] = useState<{ folder: string; words: string }>();
  const folders = new Map<string, Entry[]>();
  for (const { name, size } of data?.items ?? []) {
    const at = name.lastIndexOf("/");
    const key = name.slice(0, Math.max(at, 0));
    folders.set(key, [
      ...(folders.get(key) ?? []),
      { name: name.slice(at + 1), size },
    ]);
  }
  const total = (data?.items ?? []).reduce((sum, { size }) => sum + size, 0);
  const show = (target: string) =>
    router.push(
      `/documenti?${new URLSearchParams({ w: workspace, place: "folder:" + target })}`,
    );
  async function take() {
    const unpacked = await run(() => unpack(workspace, folder, file.id), {
      400: msg("Nothing in this archive can be kept here."),
      413: msg("The workspace has no space left."),
      503: msg(
        "The antivirus check or the storage isn’t answering. Try again shortly.",
      ),
    });
    if (!unpacked) return;
    const { folder_id, count, left } = unpacked.value;
    if (!left.length) return show(folder_id);
    setDone({
      folder: folder_id,
      words:
        (count === 1
          ? t("One file is in the new folder.")
          : t("{count} files are in the new folder.", { count })) +
        " " +
        leftOut(left),
    });
  }
  return (
    <ReaderWindow
      title={file.filename}
      place={place}
      project={project}
      close={close}
      status={busy ? t("Unpacking…") : ""}
      actions={
        <>
          <button
            type="button"
            className="button"
            onClick={() => open(sendSheet([{ kind: "file", id: file.id }]))}
          >
            <Icon name="send" size={18} />
            <span>{t("Send to…")}</span>
          </button>
          <a
            className="square bare"
            href={"/api/v1/" + path}
            download={file.filename}
            aria-label={t("Download")}
            title={t("Download")}
          >
            <Icon name="download" />
          </a>
          {writable && (
            <>
              <IconButton
                icon="remove"
                label={t("Move to the trash")}
                disabled={busy}
                onClick={async () => {
                  if (await run(() => request(path, { method: "DELETE" })))
                    close();
                }}
              />
              <button
                type="button"
                className="button primary"
                disabled={busy || !data?.items.length}
                onClick={() => void take()}
              >
                <Icon name="archive" size={18} />
                {t("Unpack here")}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="reader-body">
        <div className="reader-page archive-page" tabIndex={0}>
          {(done || problem) && (
            <div className="archive-done" role="status">
              <p>{done?.words}</p>
              <Problem>{problem}</Problem>
              {done && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => show(done.folder)}
                >
                  {t("Open the folder")}
                </button>
              )}
            </div>
          )}
          {!data ? (
            <SheetStatus error={error} retry={retry} />
          ) : (
            <div className="archive-list">
              <p className="quiet">
                {data.items.length === 1
                  ? t("1 file, {size} once unpacked", {
                      size: sizeLabel(total),
                    })
                  : t("{count} files, {size} once unpacked", {
                      count: data.items.length,
                      size: sizeLabel(total),
                    })}
              </p>
              {[...folders].map(([name, entries]) => (
                <section key={name}>
                  {name && (
                    <h3>
                      <Icon name="folder" size={18} />
                      {name.replaceAll("/", " › ")}
                    </h3>
                  )}
                  <ul className="parcel">
                    {entries.map((entry) => (
                      <li key={entry.name}>
                        <FileMark name={entry.name} />
                        <div>
                          <strong>{entry.name}</strong>
                          <span>{sizeLabel(entry.size)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </ReaderWindow>
  );
}
