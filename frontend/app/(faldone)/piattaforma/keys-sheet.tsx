import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { useChange, useMoment } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Credential {
  id: string;
  label: string;
  expires_at: string;
}
const lifetimes = {
  15: msg("15 minutes"),
  60: msg("1 hour"),
  480: msg("8 hours"),
  1440: msg("24 hours"),
};

/** The token appears once, stays in memory and leaves with the sheet. */
export function KeysSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/service-credentials`;
  const resource = useResource<{ items: Credential[] }>(path, revision);
  return (
    <SubjectSheet
      title={t("Service credentials")}
      object="key"
      workspace={workspace}
      resource={resource}
    >
      {({ items }) => <Credentials path={path} items={items} />}
    </SubjectSheet>
  );
}

function Credentials({ path, items }: { path: string; items: Credential[] }) {
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange();
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [asking, setAsking] = useState<{
    id: string;
    replace: boolean;
  } | null>(null);
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState("");
  async function issue(name: string, replaces?: string) {
    setToken("");
    setShown(false);
    setCopied("");
    const body = JSON.stringify({ label: name, minutes, replaces });
    const saved = await change.save(
      () =>
        request<{ token?: string }>(
          `${path}/${receipt(body)["Idempotency-Key"]}`,
          { method: "PUT", body },
        ),
      t("Credential created."),
    );
    if (!saved) return;
    setToken(saved.value.token ?? "");
    setLabel("");
    setAsking(null);
  }
  async function revoke({ id }: Credential) {
    const saved = await change.save(
      () => request(`${path}/${id}`, { method: "DELETE" }),
      t("Credential revoked."),
    );
    if (saved) setAsking(null);
  }
  return (
    <>
      <p>
        {t(
          "They let another program read the state of the workspace and its active modules. They don’t give access to content.",
        )}
      </p>
      {change.feedback}
      {token && (
        <section>
          <h3>{t("Copy the code now")}</h3>
          <p>{t("You can’t see it again after you close this sheet.")}</p>
          <label className="field">
            {t("Code")}
            <input
              className="input"
              readOnly
              type={shown ? "text" : "password"}
              autoComplete="off"
              value={token}
            />
          </label>
          <div role="status">{copied && <p>{copied}</p>}</div>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() =>
                void navigator.clipboard.writeText(token).then(
                  () => setCopied(t("Copied.")),
                  () => {
                    setShown(true);
                    setCopied(t("Couldn’t copy it. Select it by hand."));
                  },
                )
              }
            >
              {t("Copy")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setShown(!shown)}
            >
              {shown ? t("Hide") : t("Show")}
            </button>
          </div>
        </section>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void issue(label.trim());
        }}
      >
        <label className="field">
          {t("What it’s for")}
          <input
            className="input"
            required
            maxLength={100}
            value={label}
            onChange={({ target }) => setLabel(target.value)}
          />
        </label>
        <label className="field">
          {t("Duration")}
          <select
            className="input"
            value={minutes}
            onChange={({ target }) => setMinutes(Number(target.value))}
          >
            {Object.entries(lifetimes).map(([value, name]) => (
              <option key={value} value={value}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button className="button" disabled={change.busy || !label.trim()}>
            {t("Create the credential")}
          </button>
        </div>
      </form>
      {items.length > 0 && (
        <section>
          <h3>{t("Active::credentials")}</h3>
          <ul className="settings-list">
            {items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.label}</strong>
                  <span>
                    {t("Expires on {moment}", {
                      moment: moment(item.expires_at),
                    })}
                  </span>
                </div>
                {asking?.id === item.id ? (
                  <Confirm
                    label={`${asking.replace ? t("Replace") : t("Revoke")} ${item.label}?`}
                    effect={
                      asking.replace
                        ? t(
                            "The current code stops working and you get a new one, with the duration chosen above.",
                          )
                        : t(
                            "The program that uses it stops reading right away.",
                          )
                    }
                    action={asking.replace ? t("Replace") : t("Revoke")}
                    busy={change.busy}
                    confirm={() =>
                      void (asking.replace
                        ? issue(item.label, item.id)
                        : revoke(item))
                    }
                    cancel={() => setAsking(null)}
                  />
                ) : (
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      onClick={() => setAsking({ id: item.id, replace: true })}
                    >
                      {t("Replace")}
                      <span className="visually-hidden"> {item.label}</span>
                    </button>
                    <button
                      type="button"
                      className="button"
                      onClick={() => setAsking({ id: item.id, replace: false })}
                    >
                      {t("Revoke")}
                      <span className="visually-hidden"> {item.label}</span>
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
