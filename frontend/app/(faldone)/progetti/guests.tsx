import { useState } from "react";
import { localEventDay, request } from "../../model";
import { msg, t } from "../../text";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

const sections = {
  tasks: msg("Shared tasks"),
  calendar: msg("Events of the project lead"),
  notes: msg("Notes shared with the project"),
} as const;
type Section = keyof typeof sections;
interface Grant {
  account_id: string;
  sections: Section[];
  revision: number;
  expires_at: string | null;
}
const durations = [
  [1, msg("24 hours")],
  [7, msg("7 days")],
  [29, msg("29 days")],
] as const;

/** People outside the workspace who can read parts of the project for a while. */
export function Guests({ path }: { path: string }) {
  const { revision, refresh, zone } = useWorkspace();
  const { data, error, retry } = useResource<{ items: Grant[] }>(
    path,
    revision,
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState("");
  const [days, setDays] = useState(1);
  const [allowed, setAllowed] = useState<Section[]>(["tasks"]);
  const [done, setDone] = useState("");
  const current =
    data?.items.filter(
      ({ expires_at: until }) => until && Date.parse(until) > Date.now(),
    ) ?? [];

  async function save(id: string, expires_at: string | null, parts: Section[]) {
    setDone("");
    const saved = await run(
      () =>
        request(`${path}/${id}`, {
          method: "PUT",
          body: JSON.stringify({
            revision:
              data?.items.find(({ account_id }) => account_id === id)
                ?.revision ?? 0,
            sections: parts,
            expires_at,
          }),
        }),
      {
        400: msg("Check the account code and what they can see."),
        403: msg("This account can’t receive guest access."),
        404: msg(
          "This account can’t be found, or guest access isn’t active here.",
        ),
      },
    );
    if (!saved) return;
    setDone(expires_at ? t("Access granted.") : t("Access removed."));
    setAdding(false);
    setAccount("");
  }

  return (
    <section>
      <h3>{t("External guests")}</h3>
      {!data ? (
        error === undefined ? (
          <p role="status" className="loading">
            {t("Loading…")}
          </p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t load the guests.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )
      ) : (
        <>
          {!current.length && (
            <p className="quiet">
              {t("No one from outside sees the project.")}
            </p>
          )}
          <ul className="roster">
            {current.map((grant) => (
              <li key={grant.account_id}>
                <div>
                  <strong>{grant.account_id}</strong>
                  <span className="quiet">
                    {t("Until {day}, {time}. {names}.", {
                      day: fullDayLabel(localEventDay(grant.expires_at!, zone)),
                      time: timeLabel(grant.expires_at!, zone),
                      names: grant.sections
                        .map((section) => t(sections[section]))
                        .join(", "),
                    })}
                  </span>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void save(grant.account_id, null, grant.sections)
                    }
                  >
                    {t("Remove access")}
                    <span className="visually-hidden">
                      {" "}
                      {t("for {id}", { id: grant.account_id })}
                    </span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          reason={t(
            "For guest access, you need a recent sign-in with two-step verification. Confirm, then make the change again.",
          )}
          confirmed={clear}
        />
      )}
      {data && !adding && (
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => setAdding(true)}
          >
            {t("Let a guest in")}
          </button>
        </div>
      )}
      {data && adding && (
        <form
          className="part"
          onSubmit={(event) => {
            event.preventDefault();
            void save(
              account.trim().toLowerCase(),
              new Date(Date.now() + days * 86_400_000).toISOString(),
              allowed,
            );
          }}
        >
          <label className="field">
            {t("Account code")}
            <input
              className="input"
              required
              maxLength={36}
              autoComplete="off"
              pattern="\s*[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\s*"
              title={t("The code that guests find in their profile")}
              value={account}
              onChange={({ target }) => setAccount(target.value)}
            />
          </label>
          <p className="quiet">
            {t("Guests find it in their profile. They can only read.")}
          </p>
          <fieldset className="plain">
            <legend>{t("What they see")}</legend>
            {(Object.keys(sections) as Section[]).map((section) => (
              <label key={section} className="check">
                <input
                  type="checkbox"
                  role="switch"
                  checked={allowed.includes(section)}
                  onChange={({ target }) =>
                    setAllowed(
                      target.checked
                        ? [...allowed, section]
                        : allowed.filter((entry) => entry !== section),
                    )
                  }
                />
                <span>{t(sections[section])}</span>
              </label>
            ))}
          </fieldset>
          <div className="choices" role="group" aria-label={t("For how long")}>
            {durations.map(([count, label]) => (
              <button
                key={count}
                type="button"
                aria-pressed={days === count}
                onClick={() => setDays(count)}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <div className="actions">
            <button className="button" disabled={busy || !allowed.length}>
              {t("Grant access")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setAdding(false)}
            >
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
