import { useState } from "react";
import { localEventDay, request } from "../../model";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { FolderSolid } from "../art";
import { FileMark } from "../form-parts";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { itemCount } from "./desk";
import { sizeLabel } from "./files";

interface TrashedFile {
  id: string;
  filename: string;
  folder_id: string;
  folder: string;
  size_bytes: number;
  trashed_at: string;
  file_revision: number;
  /** The workspace keeps deleted files for a minimum time. */
  can_purge: boolean;
  /** Set when a newer content replaced this one. */
  version_number: number | null;
}

interface TrashedFolder {
  id: string;
  name: string;
  trashed_at: string;
  files: number;
  notes: number;
}

/** Folders come back whole, with the documents that left with them. */
export function TrashedFolders() {
  const { id: workspace, zone, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage`;
  const { data } = useResource<TrashedFolder[]>(
    base + "/folder-trash",
    revision,
  );
  const { run, busy, problem } = useAction(refresh);
  if (!data?.length) return null;
  return (
    <>
      <ul className="settings-list" aria-label={t("Deleted folders")}>
        {data.map(({ id, name, trashed_at, files, notes }) => (
          <li key={id}>
            <FolderSolid full={files + notes > 0} />
            <div>
              <strong>{name}</strong>
              <span>
                {itemCount(files + notes)}. {t("In the trash since")}{" "}
                {fullDayLabel(localEventDay(trashed_at, zone))}
              </span>
            </div>
            <button
              type="button"
              className="button"
              disabled={busy}
              aria-label={t("Restore {filename}", { filename: name })}
              onClick={() =>
                void run(() =>
                  request(`${base}/folders/${id}/restore`, { method: "POST" }),
                )
              }
            >
              {t("Restore")}
            </button>
          </li>
        ))}
      </ul>
      <Problem>{problem}</Problem>
    </>
  );
}

const trashedName = ({ filename, version_number }: TrashedFile) =>
  version_number
    ? t("version {version} of {filename}", {
        version: version_number,
        filename,
      })
    : filename;

export function Trash({ query }: { query: string }) {
  const { id: workspace, zone, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage`;
  const { data, error, retry } = useResource<{
    files: TrashedFile[];
    next: string | null;
  }>(base + "/trash?" + new URLSearchParams({ q: query }), revision);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [purging, setPurging] = useState("");
  if (!data)
    return error === undefined ? (
      <p role="status" className="loading">
        {t("Loading the trash…")}
      </p>
    ) : (
      <p className="problem" role="alert">
        {t("Couldn’t load the trash.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  return (
    <>
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          multifactor={false}
          reason={t(
            "To delete a file, you need a recent sign-in. Confirm, then try again.",
          )}
          confirmed={clear}
        />
      )}
      {data.files.length ? (
        <ul className="settings-list">
          {data.files.map((file) => (
            <li key={file.id}>
              <FileMark name={file.filename} />
              <div>
                <strong>{file.filename}</strong>
                <span>
                  {file.folder}, {sizeLabel(file.size_bytes)}.{" "}
                  {file.version_number
                    ? t("Version {version}, replaced", {
                        version: file.version_number,
                      })
                    : t("In the trash since")}{" "}
                  {fullDayLabel(localEventDay(file.trashed_at, zone))}
                </span>
              </div>
              {purging !== file.id && (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={
                      file.version_number
                        ? t(
                            "Recover version {version} of {filename} as a copy",
                            {
                              version: file.version_number,
                              filename: file.filename,
                            },
                          )
                        : t("Restore {filename}", { filename: file.filename })
                    }
                    onClick={() =>
                      void run(() =>
                        request(
                          `${base}/folders/${file.folder_id}/files/${file.id}/restore`,
                          { method: "POST" },
                        ),
                      )
                    }
                  >
                    {file.version_number
                      ? t("Recover as a copy")
                      : t("Restore")}
                  </button>
                  {file.can_purge && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => {
                        clear();
                        setPurging(file.id);
                      }}
                    >
                      {t("Delete")}
                      <span className="visually-hidden">
                        {" "}
                        {t("{name} forever", { name: trashedName(file) })}
                      </span>
                    </button>
                  )}
                </div>
              )}
              {purging === file.id && (
                <Confirm
                  label={t("Delete {name} forever?", {
                    name: trashedName(file),
                  })}
                  effect={
                    file.version_number
                      ? t("This version can’t be recovered. The others stay.")
                      : t("The file can’t be recovered.")
                  }
                  action={t("Delete forever")}
                  busy={busy}
                  confirm={() =>
                    void run(
                      () =>
                        request(
                          `${base}/folders/${file.folder_id}/files/${file.id}/purge?revision=${file.file_revision}`,
                          { method: "DELETE" },
                        ),
                      {
                        409: msg(
                          "The file has changed, or it must still be kept. Check it and try again.",
                        ),
                      },
                    )
                  }
                  cancel={() => {
                    clear();
                    setPurging("");
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">
          {query
            ? t("No files in the trash match the search.")
            : t("There are no single files in the trash.")}
        </p>
      )}
      {data.next && (
        <p className="quiet">
          {t("You see 50 files here. Search by name to find the others.")}
        </p>
      )}
      {data.files.some((file) => !file.can_purge) && (
        <p className="quiet">
          {t(
            "The workspace keeps files in the trash for a minimum time. After that, “Delete” appears here too.",
          )}
        </p>
      )}
    </>
  );
}
