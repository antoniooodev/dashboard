import { useState } from "react";
import { request } from "../model";
import { msg, t } from "../text";
import { Confirm } from "./amministrazione/parts";
import { FreshSignIn, Problem } from "./sheet";
import { useAction, useReceipt, useResource, useWorkspace } from "./workspace";

export type TemplateKind = "task" | "project" | "note";
interface Template<Fields> {
  id: string;
  name: string;
  /** Shared templates list only their name. */
  fields?: Fields;
}

/** Notes have personal templates only. */
export function useTemplates<Fields>(kind: TemplateKind, revision = 0) {
  const { id } = useWorkspace();
  const path = `workspaces/${id}/templates/${kind}`;
  const own = useResource<Template<Fields>[]>(path, revision);
  const shared = useResource<{
    items: Template<Fields>[];
    can_publish: boolean;
  }>(kind === "note" ? null : path + "/shared", revision);
  return { path, own, shared };
}

/** Offers saved templates. Without any, a new item does not mention them. */
export function TemplateChoice<Fields>({
  kind,
  apply,
}: {
  kind: TemplateKind;
  apply: (fields: Fields) => void;
}) {
  const templates = useTemplates<Fields>(kind);
  const own = templates.own.data ?? [];
  const shared = templates.shared.data?.items ?? [];
  const [chosen, setChosen] = useState("");
  const { run, busy, problem } = useAction(() => undefined);
  if (!own.length && !shared.length) return null;
  async function choose(value: string) {
    setChosen(value);
    const template = [...own, ...shared].find((entry) => entry.id === value);
    if (!template) return;
    const loaded = await run(async () =>
      template.fields
        ? template
        : request<Template<Fields>>(`${templates.path}/shared/${template.id}`),
    );
    if (loaded?.value.fields) apply(loaded.value.fields);
  }
  return (
    <>
      <label className="field">
        {t("Start from a template")}
        <select
          className="input"
          value={chosen}
          disabled={busy}
          onChange={({ target }) => void choose(target.value)}
        >
          <option value="">{t("None")}</option>
          {(
            [
              [t("Yours::templates"), own],
              [t("From the workspace"), shared],
            ] as const
          ).map(
            ([label, entries]) =>
              entries.length > 0 && (
                <optgroup key={label} label={label}>
                  {entries.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </label>
      <Problem>{problem}</Problem>
    </>
  );
}

/** Saves the open item as a template, and removes earlier templates. */
export function TemplateManager({
  kind,
  name: suggested,
  fields,
}: {
  kind: TemplateKind;
  name: string;
  /** Read when the reader saves, so that the latest changes are included. */
  fields: () => object | Promise<object>;
}) {
  const [saves, setSaves] = useState(0);
  const { path, own, shared } = useTemplates(kind, saves);
  const [name, setName] = useState(suggested);
  const [everyone, setEveryone] = useState(false);
  const [removing, setRemoving] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(() =>
    setSaves((count) => count + 1),
  );
  const receipt = useReceipt();
  const mayPublish = shared.data?.can_publish ?? false;
  const publish = everyone && mayPublish;
  const place = publish ? path + "/shared" : path;

  async function save() {
    setDone("");
    const saved = await run(
      async () => {
        const body = JSON.stringify({
          name: name.trim(),
          fields: await fields(),
        });
        const id = receipt(place + body)["Idempotency-Key"];
        return request(`${place}/${id}`, { method: "PUT", body });
      },
      {
        400: msg(
          "It’s too long to become a template, or something is missing.",
        ),
        409: msg(
          "You already have a template with this name, or there are already 50.",
        ),
      },
    );
    if (!saved) return;
    // The same content under the same name must report the used name.
    receipt("");
    setDone(
      publish
        ? t("Template published: now the whole workspace sees it.")
        : t("Template saved."),
    );
  }
  async function remove(address: string, wasShared: boolean) {
    setDone("");
    const removed = await run(() => request(address, { method: "DELETE" }));
    if (!removed) return;
    setRemoving("");
    setDone(wasShared ? t("Template withdrawn.") : t("Template deleted."));
  }
  const rows = [
    ...(own.data ?? []).map((entry) => ({
      ...entry,
      address: `${path}/${entry.id}`,
      shared: false,
    })),
    ...(mayPublish ? shared.data!.items : []).map((entry) => ({
      ...entry,
      address: `${path}/shared/${entry.id}`,
      shared: true,
    })),
  ];
  return (
    <section>
      <h3>{t("Templates")}</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          {t("Template name")}
          <input
            className="input"
            required
            maxLength={160}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
        </label>
        {mayPublish && (
          <label className="check">
            <input
              type="checkbox"
              checked={everyone}
              onChange={({ target }) => setEveryone(target.checked)}
            />
            <span>{t("Make it available to the whole workspace")}</span>
          </label>
        )}
        <div className="actions">
          <button className="button" disabled={busy || !name.trim()}>
            {t("Save as a template")}
          </button>
        </div>
      </form>
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          reason={t(
            "To change the workspace templates, you need a recent sign-in with two-step verification. Confirm, then try again.",
          )}
          confirmed={clear}
        />
      )}
      {rows.length > 0 && (
        <ul className="settings-list" aria-label={t("Saved templates")}>
          {rows.map((entry) => {
            const action = entry.shared ? t("Withdraw") : t("Delete");
            return (
              <li key={entry.address}>
                <div>
                  <strong>{entry.name}</strong>
                  <span>
                    {entry.shared
                      ? t("From the workspace")
                      : t("Only yours::template")}
                  </span>
                </div>
                {removing === entry.address ? (
                  <Confirm
                    label={`${action} ${entry.name}?`}
                    effect={
                      entry.shared
                        ? t(
                            "No one can use it any more. What has already been created doesn’t change.",
                          )
                        : t(
                            "The template disappears forever. What you’ve already created doesn’t change.",
                          )
                    }
                    action={
                      entry.shared
                        ? t("Withdraw the template")
                        : t("Delete the template")
                    }
                    busy={busy}
                    confirm={() => void remove(entry.address, entry.shared)}
                    cancel={() => {
                      clear();
                      setRemoving("");
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="button"
                    onClick={() => setRemoving(entry.address)}
                  >
                    {action}
                    <span className="visually-hidden"> {entry.name}</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
