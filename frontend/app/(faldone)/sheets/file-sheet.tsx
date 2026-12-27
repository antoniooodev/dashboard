"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { t } from "../../text";
import {
  acceptedFiles,
  fileProblem,
  readFile,
  sizeLabel,
  uploadMessages,
  type Folder,
  type StoredFile,
} from "../documenti/files";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { FileLinks, useFileLinks } from "./file-links";
import { FilePreview } from "./file-preview";

/** The editor brings its own engine, which most people never need. */
const PdfEditor = dynamic(() => import("../pdf/editor"), { ssr: false });

/** Writes in a text file. Every save keeps the earlier text as a version. */
function TextEditor({
  href,
  busy,
  save,
  close,
}: {
  href: string;
  busy: boolean;
  save: (text: string) => Promise<string>;
  close: () => void;
}) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetch(href, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new ApiError(response.status);
        setText(await response.text());
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [href]);
  return (
    <div>
      {text === undefined ? (
        <p role="status">
          {failed ? t("This file can’t be read.") : t("Opening the file…")}
        </p>
      ) : (
        <textarea
          className="input text-file"
          autoFocus
          spellCheck
          rows={22}
          aria-label={t("Text of the file")}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      )}
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={busy || !text}
          onClick={async () => {
            if (text && !(await save(text))) close();
          }}
        >
          {t("Save")}
        </button>
        <button type="button" className="button" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </div>
  );
}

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

export function FileSheet({
  folder: folderId,
  id,
  editing = false,
}: {
  folder: string;
  id: string;
  /** Opens the editor at once. */
  editing?: boolean;
}) {
  const [edited, setEdited] = useState(editing);
  const shelf = useSheetFrame();
  function finish() {
    setEdited(false);
    if (editing) shelf.replace(`file:${folderId}/${id}`);
  }
  const { id: workspace, projects, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage/folders`;
  const directory = useResource<{ folders: Folder[] }>(base, revision);
  const listing = useResource<{ files: StoredFile[] }>(
    `${base}/${folderId}/files`,
    revision,
  );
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
  const href = "/api/v1/" + path;
  const project = projects.get(folder?.project_id ?? "");
  const missing = listing.data && !file ? 404 : undefined;

  /** Keeps new content as a version, and says why it is refused. */
  async function replace(next: File) {
    setRefused("");
    if (!file) return "";
    const reason = fileProblem(next);
    if (reason) {
      setRefused(reason);
      return reason;
    }
    const data = await readFile(next);
    const key = file.file_revision + data;
    if (attempt.current.key !== key)
      attempt.current = { key, id: crypto.randomUUID() };
    const done = await run(
      () =>
        request(path + "/content", {
          method: "PATCH",
          body: JSON.stringify({
            filename: file.filename,
            data,
            revision: file.file_revision,
            upload_id: attempt.current.id,
          }),
        }),
      uploadMessages,
    );
    return done ? "" : t("Couldn’t save the file. Try again.");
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
    folder?.owned && folder.scope !== "personal" && file?.ready
      ? path + "/external-links"
      : null,
    file?.file_revision ?? 0,
  );
  if (!file || !folder)
    return (
      <Sheet
        title={t("Files")}
        kind={t("File")}
        project={project}
        object="documents"
      >
        <SheetStatus
          error={listing.error ?? directory.error ?? missing}
          retry={() => {
            listing.retry();
            directory.retry();
          }}
        />
      </Sheet>
    );
  const frame = {
    title: file.filename,
    kind: t("{folder}, file", { folder: folder.name }),
    project,
    object: "documents",
  } as const;
  if (file.trashed_at)
    return (
      <Sheet {...frame}>
        <div>
          <p>{t("This file is in the trash.")}</p>
          {folder.writable && (
            <div className="actions">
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
            </div>
          )}
          <Problem>{problem}</Problem>
        </div>
      </Sheet>
    );
  if (!file.ready)
    return (
      <Sheet {...frame}>
        <p>{t("The upload isn’t finished.")}</p>
      </Sheet>
    );
  const pdf = /\.pdf$/i.test(file.filename);
  const editable = folder.writable && /\.(pdf|txt|md)$/i.test(file.filename);
  const tabs = [
    ["facts", t("Details")],
    ...(folder.writable ? ([["versions", t("Versions")]] as const) : []),
    ...(links.data ? ([["links", t("Link")]] as const) : []),
  ] as const;
  const shown = tabs.some(([name]) => name === tab) ? tab : "facts";
  return (
    <Sheet
      {...frame}
      wide
      foot={
        <>
          {folder.writable && (
            <>
              <span className="apart">
                <IconButton
                  icon="remove"
                  label={t("Move to the trash")}
                  bare={false}
                  disabled={busy}
                  onClick={() =>
                    void run(() => request(path, { method: "DELETE" }))
                  }
                />
              </span>
              {editable && (
                <button
                  type="button"
                  className="button"
                  disabled={busy || edited}
                  onClick={() => setEdited(true)}
                >
                  <Icon name={pdf ? "sign" : "edit"} size={18} />
                  {pdf ? t("Edit and sign") : t("Edit")}
                </button>
              )}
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
                accept={acceptedFiles}
                onChange={(event) => {
                  const next = event.target.files?.[0];
                  event.target.value = "";
                  if (next) void replace(next);
                }}
              />
            </>
          )}
          <a className="button primary" href={href} download={file.filename}>
            <Icon name="download" size={18} />
            {t("Download")}
          </a>
        </>
      }
    >
      {edited && pdf && (
        <PdfEditor
          href={href}
          filename={file.filename}
          save={folder.writable ? replace : undefined}
          close={finish}
        />
      )}
      {edited && editable && !pdf ? (
        <TextEditor
          href={href}
          busy={busy}
          save={(text) => replace(new File([text], file.filename))}
          close={finish}
        />
      ) : (
        <FilePreview
          key={file.file_revision}
          href={href}
          filename={file.filename}
        />
      )}
      <div>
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
              <dd>{folder.name}</dd>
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
              /\.(txt|md|pdf)$/i.test(file.filename) && (
                <div className="part">
                  <p>{t("Search finds this file only by name.")}</p>
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void index()}
                    >
                      {t("Search the text too")}
                    </button>
                  </div>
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
      </div>
    </Sheet>
  );
}
