"use client";

import { useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { signIn } from "../../sign-in";
import { t } from "../../text";
import { extensionOf } from "../documenti/desk";
import {
  fileProblem,
  isArchive,
  isSearchable,
  readFile,
  sizeLabel,
  uploadMessages,
  type Folder,
  type StoredFile,
} from "../documenti/files";
import { sendSheet } from "../documenti/transfers";
import { Icon } from "../icons";
import { Reader, ReaderNotice } from "../reader/reader";
import { Problem, SheetStatus, useSheetFrame } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { ArchivePage } from "./archive-page";
import { FileLinks, useFileLinks } from "./file-links";

function Versions({
  path,
  file,
  restore,
  busy,
}: {
  path: string;
  file: StoredFile;
  restore: (file: File) => void;
  busy: boolean;
}) {
  const { zone } = useWorkspace();
  const [failed, setFailed] = useState(false);
  const { data, error } = useResource<{
    items: { id: string; version_number: number; superseded_at: string }[];
    next: number | null;
  }>(path + "/versions", file.file_revision);
  async function recover(id: string) {
    setFailed(false);
    try {
      const response = await fetch(`/api/v1/${path}/versions/${id}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new ApiError(response.status);
      const bytes = await response.blob();
      restore(new File([bytes], file.filename, { type: bytes.type }));
    } catch {
      setFailed(true);
    }
  }
  if (!data)
    return (
      <p className="quiet" role="status">
        {error === undefined
          ? t("Loading versions…")
          : t("Earlier versions aren’t available now.")}
      </p>
    );
  if (!data.items.length)
    return (
      <p className="quiet">
        {t(
          "This is the only version. If you replace the file, the earlier one stays here.",
        )}
      </p>
    );
  return (
    <>
      <ul className="trail">
        <li>
          <strong>
            {t("Version {version}, now", { version: file.file_revision })}
          </strong>
          <span>{sizeLabel(file.size_bytes)}</span>
        </li>
        {data.items.map(({ id, version_number, superseded_at }) => (
          <li key={id}>
            <strong>
              {t("Version {version}", { version: version_number })}
            </strong>
            <span>
              {t("Replaced {day}", {
                day: fullDayLabel(localEventDay(superseded_at, zone)),
              })}
            </span>
            <div className="actions">
              <a
                className="button"
                href={`/api/v1/${path}/versions/${id}`}
                download={file.filename}
                aria-label={t("Download version {version}", {
                  version: version_number,
                })}
              >
                {t("Download")}
              </a>
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={t("Restore version {version}", {
                  version: version_number,
                })}
                onClick={() => void recover(id)}
              >
                {t("Restore")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {data.next && (
        <p className="quiet">{t("You see the last 20 versions kept here.")}</p>
      )}
      <Problem>
        {failed ? t("Couldn’t read this version. Try again.") : ""}
      </Problem>
    </>
  );
}

/** A file of the library, open in its window. */
export function FileSheet({
  folder: folderId,
  id,
}: {
  folder: string;
  id: string;
}) {
  const { id: workspace, projects, revision, refresh, open } = useWorkspace();
  const { close } = useSheetFrame();
  const base = `workspaces/${workspace}/storage/folders`;
  const directory = useResource<{ folders: Folder[] }>(base, revision);
  const listing = useResource<{
    files: StoredFile[];
    /** Present when this person may give links to people outside. */
    external_links?: true;
  }>(`${base}/${folderId}/files`, revision);
  const picker = useRef<HTMLInputElement>(null);
  const { run, busy, problem } = useAction(refresh);
  const [refused, setRefused] = useState("");
  const [indexing, setIndexing] = useState("");
  const [tab, setTab] = useState("facts");
  // A repeated upload of the same bytes must not make a second copy.
  const attempt = useRef({ key: "", id: "" });
  const folder = directory.data?.folders.find((item) => item.id === folderId);
  const file = listing.data?.files.find((item) => item.id === id);
  const path = `${base}/${folderId}/files/${id}`;
  const project = projects.get(folder?.project_id ?? "");
  const missing = listing.data && !file ? 404 : undefined;

  /** Keeps new content as a version, and says why it is refused. */
  async function keep(next: File): Promise<number | string> {
    if (!file) return "";
    const data = await readFile(next);
    const key = file.file_revision + data;
    if (attempt.current.key !== key)
      attempt.current = { key, id: crypto.randomUUID() };
    try {
      await request(path + "/content", {
        method: "PATCH",
        body: JSON.stringify({
          filename: file.filename,
          data,
          revision: file.file_revision,
          upload_id: attempt.current.id,
        }),
      });
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) signIn();
      if (status === 409) refresh();
      const known = uploadMessages[status as keyof typeof uploadMessages];
      return known
        ? t(known)
        : status === 409
          ? t("Someone saved this file meanwhile.")
          : t("Couldn’t save the file. Try again.");
    }
    refresh();
    return file.file_revision + 1;
  }
  async function replace(next: File) {
    setRefused("");
    const reason = fileProblem(next);
    const answer = reason || (await keep(next));
    if (typeof answer === "string") setRefused(answer);
  }
  async function index() {
    setIndexing("");
    const done = await run(() =>
      request<{ indexed: boolean }>(path + "/search-index", { method: "PUT" }),
    );
    if (done)
      setIndexing(
        done.value.indexed
          ? t("Search now finds the text of this file too.")
          : t("This file has no text to search."),
      );
  }
  const links = useFileLinks(
    listing.data?.external_links && file?.ready
      ? path + "/external-links"
      : null,
    file?.file_revision ?? 0,
  );
  if (!file || !folder)
    return (
      <ReaderNotice title={t("File")} place={t("Documents")}>
        <SheetStatus
          error={listing.error ?? directory.error ?? missing}
          retry={() => {
            listing.retry();
            directory.retry();
          }}
        />
      </ReaderNotice>
    );
  const place = folder.desk ? t("Desk") : folder.name;
  if (file.trashed_at || !file.ready)
    return (
      <ReaderNotice title={file.filename} place={place}>
        <p>
          {file.trashed_at
            ? t("This file is in the trash.")
            : t("The upload isn’t finished.")}
        </p>
        {file.trashed_at && folder.writable && (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() =>
              void run(() => request(path + "/restore", { method: "POST" }))
            }
          >
            {t("Restore")}
          </button>
        )}
        <Problem>{problem}</Problem>
      </ReaderNotice>
    );
  if (isArchive(file.filename))
    return (
      <ArchivePage
        file={file}
        folder={folderId}
        place={place}
        writable={folder.writable}
        project={project}
      />
    );
  const tabs = [
    ["facts", t("File")],
    ...(folder.writable ? ([["versions", t("Versions")]] as const) : []),
    ...(links.data ? ([["links", t("Link")]] as const) : []),
  ] as const;
  const shown = tabs.some(([name]) => name === tab) ? tab : "facts";
  return (
    <Reader
      file={{
        name: file.filename,
        href: "/api/v1/" + path,
        version: file.file_revision,
      }}
      place={place}
      project={project}
      folder={folderId}
      save={folder.writable ? keep : undefined}
      details={
        <>
          {tabs.length > 1 && (
            <div
              className="choices track"
              role="group"
              aria-label={t("About the file")}
            >
              {tabs.map(([name, label]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={shown === name}
                  onClick={() => setTab(name)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {shown === "facts" && (
            <>
              <dl className="facts">
                <dt>{t("Folder")}</dt>
                <dd>{place}</dd>
                <dt>{t("Size")}</dt>
                <dd>{sizeLabel(file.size_bytes)}</dd>
                <dt>{t("Version")}</dt>
                <dd>{file.file_revision}</dd>
                {folder.classification !== "internal" && (
                  <>
                    <dt>{t("Level")}</dt>
                    <dd>
                      {folder.classification === "restricted"
                        ? t("Restricted")
                        : t("Confidential")}
                    </dd>
                  </>
                )}
              </dl>
              {folder.writable &&
                folder.classification !== "restricted" &&
                file.indexed === false &&
                !indexing &&
                isSearchable(file.filename) && (
                  <div className="part">
                    <p>{t("Search finds this file only by name.")}</p>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void index()}
                    >
                      {t("Search the text too")}
                    </button>
                  </div>
                )}
              {folder.classification !== "restricted" && (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => open(sendSheet([{ kind: "file", id }]))}
                  >
                    <Icon name="send" size={18} />
                    {t("Send to…")}
                  </button>
                </div>
              )}
              {folder.writable && (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => picker.current?.click()}
                  >
                    <Icon name="swap" size={18} />
                    {t("Replace")}
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    hidden
                    aria-label={t("New version of the file")}
                    accept={extensionOf(file.filename)}
                    onChange={(event) => {
                      const next = event.target.files?.[0];
                      event.target.value = "";
                      if (next) void replace(next);
                    }}
                  />
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={async () => {
                      if (await run(() => request(path, { method: "DELETE" })))
                        close();
                    }}
                  >
                    <Icon name="remove" size={18} />
                    {t("Move to the trash")}
                  </button>
                </div>
              )}
            </>
          )}
          {shown === "versions" && (
            <Versions
              path={path}
              file={file}
              busy={busy}
              restore={(next) => void replace(next)}
            />
          )}
          {shown === "links" && (
            <FileLinks path={path + "/external-links"} links={links} />
          )}
          {(busy || indexing) && (
            <p role="status">{busy ? t("One moment…") : indexing}</p>
          )}
          <Problem>{refused || problem}</Problem>
        </>
      }
    />
  );
}
