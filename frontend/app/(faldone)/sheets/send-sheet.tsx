"use client";

import { useId, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { useDesk } from "../documenti/desk";
import { sizeLabel } from "../documenti/files";
import { archiveNameOf, sentItems } from "../documenti/transfers";
import { FileMark } from "../form-parts";
import { Icon } from "../icons";
import { Face, type PersonSummary } from "../person";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

const shown = 4;

/** Sends copies of files, folders and notes to a person of the workspace. */
export function SendSheet({ id }: { id: string }) {
  const { id: workspace, revision, refresh, open } = useWorkspace();
  const { replace } = useSheetFrame();
  const form = useId();
  const chosen = sentItems(id);
  const desk = useDesk(workspace, revision);
  const [query, setQuery] = useState("");
  const [person, setPerson] = useState<PersonSummary | null>(null);
  const [message, setMessage] = useState("");
  const [together, setTogether] = useState(false);
  const people = useResource<{ items: PersonSummary[] }>(
    `workspaces/${workspace}/storage/transfers/recipients?q=${encodeURIComponent(query.trim())}`,
    0,
  );
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const names = desk.data && [
    ...desk.data.folders
      .filter((folder) => chosen.folders.includes(folder.id))
      .map(({ id, name }) => ({ id, name, about: t("Folder") })),
    ...desk.data.files
      .filter((file) => chosen.files.includes(file.id))
      .map(({ id, filename, size_bytes }) => ({
        id,
        name: filename,
        about: sizeLabel(size_bytes),
      })),
    ...desk.data.notes
      .filter((note) => chosen.notes.includes(note.id))
      .map(({ id, title }) => ({
        id,
        name: title,
        about: t("Note, sent as Markdown"),
      })),
  ];
  const several =
    chosen.files.length + chosen.folders.length + chosen.notes.length > 1;
  const archive = chosen.folders.length > 0 || (several && together);
  const listed = [
    ...(person ? [person] : []),
    ...(people.data?.items ?? []).filter((other) => other.id !== person?.id),
  ];

  async function send() {
    if (!person) return;
    const content = {
      recipient_id: person.id,
      message: message.trim(),
      ...chosen,
      ...(archive && {
        archive: archiveNameOf((names ?? []).map(({ name }) => name)) + ".zip",
      }),
    };
    const transfer = receipt(JSON.stringify(content))["Idempotency-Key"];
    const sent = await run(
      () =>
        request(`workspaces/${workspace}/storage/transfers`, {
          method: "POST",
          body: JSON.stringify({ id: transfer, ...content }),
        }),
      {
        400: msg("There is nothing to send in what you chose."),
        403: msg("Restricted files can’t be sent."),
        404: msg("The files or the person are no longer available."),
        413: msg("It’s too much at once, or the workspace has no space left."),
        503: msg("The storage isn’t answering. Try again shortly."),
      },
    );
    if (sent) replace("transfer:" + transfer);
  }
  if (!names?.length)
    return (
      <Sheet title={t("Send files")} kind={t("Documents")} object="documents">
        <SheetStatus
          error={desk.error ?? (desk.data ? 404 : undefined)}
          retry={desk.retry}
        />
      </Sheet>
    );
  return (
    <Sheet
      title={t("Send files")}
      kind={t("Documents")}
      object="documents"
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !person}
        >
          <Icon name="send" size={18} />
          {busy
            ? t("Sending…")
            : person
              ? t("Send to {name}", { name: person.name })
              : t("Send")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <ul className="parcel" aria-label={t("What you send")}>
          {names.slice(0, shown).map(({ id, name, about }) => (
            <li key={id}>
              <FileMark name={name.includes(".") ? name : name + ".—"} />
              <div>
                <strong>{name}</strong>
                <span>{about}</span>
              </div>
            </li>
          ))}
          {names.length > shown && (
            <li className="quiet">
              {t("and {count} more", { count: names.length - shown })}
            </li>
          )}
        </ul>
        <label className="field">
          {t("To whom")}
          <input
            className="input"
            type="search"
            data-first-field=""
            value={query}
            maxLength={100}
            placeholder={t("Search the workspace")}
            onChange={({ target }) => setQuery(target.value)}
          />
        </label>
        <ul className="steps people" aria-label={t("People")}>
          {listed.map((other) => (
            <li key={other.id}>
              <label>
                <Face person={other} workspace={workspace} />
                <span>
                  {other.name}{" "}
                  {other.title && <span className="quiet">{other.title}</span>}
                </span>
                <input
                  type="radio"
                  name={form + "person"}
                  checked={person?.id === other.id}
                  disabled={busy}
                  onChange={() => setPerson(other)}
                />
              </label>
            </li>
          ))}
        </ul>
        {people.error !== undefined ? (
          <Problem>{t("Couldn’t search for people.")}</Problem>
        ) : (
          people.data &&
          !listed.length && <p className="quiet">{t("No one found.")}</p>
        )}
        <label className="field">
          {t("Message")}
          <textarea
            className="input"
            rows={2}
            maxLength={500}
            value={message}
            placeholder={t("Add a line, if you like")}
            onChange={({ target }) => setMessage(target.value)}
          />
        </label>
        {several && (
          <label className="check">
            <input
              type="checkbox"
              checked={archive}
              disabled={busy || chosen.folders.length > 0}
              onChange={({ target }) => setTogether(target.checked)}
            />
            <span>{t("Pack everything into one ZIP archive")}</span>
          </label>
        )}
        <p className="quiet">
          {chosen.folders.length > 0 && !several
            ? t("The folder travels as a ZIP archive.") + " "
            : ""}
          {t(
            "They get copies, once they accept. Until then you can take them back.",
          )}{" "}
          <button
            type="button"
            className="link"
            onClick={() => open("transfers:")}
          >
            {t("See what you sent")}
          </button>
        </p>
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}
