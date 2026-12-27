import { useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { Feeds, Subscription } from "./feeds-parts";
import { rememberReturn } from "../../sign-in";
import { lowered, msg, t } from "../../text";
import { AreaObject } from "../art";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { addDays, fullDayLabel, isDay, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

interface Source {
  provider: "google" | "microsoft";
  available: boolean;
  synced_at: string | null;
}
const names = { google: msg("Google Calendar"), microsoft: msg("Outlook") };

/** External calendars, calendar files and what others learn about free time. */
export function CalendarsSheet({ sync }: { sync: string | null }) {
  return (
    <Sheet
      place="center"
      title={t("Connected calendars")}
      kind={t("Calendar")}
      object="calendar"
    >
      <Feeds />
      <Subscription />
      <Sources sync={sync} />
      <Export />
      <Import />
      <Sharing />
    </Sheet>
  );
}

function Sources({ sync }: { sync: string | null }) {
  const { id, zone, revision, refresh } = useWorkspace();
  const path = `workspaces/${id}/calendar/providers`;
  const { data, error, retry } = useResource<Source[]>(path, revision);
  const { run, busy, problem } = useAction(refresh);
  const visible = data?.filter(
    (source) => source.available || source.synced_at,
  );
  async function connect({ provider }: Source) {
    const started = await run(() =>
      request<{ authorization_url: string }>(`${path}/${provider}/sync`, {
        method: "POST",
      }),
    );
    if (!started) return;
    // The provider returns to the start page, which leads back here.
    rememberReturn(`/agenda?w=${id}&sheet=calendars:`);
    location.assign(started.value.authorization_url);
  }
  // Without credentials of the services there is nothing to choose here.
  if (!sync && !visible?.length && error === undefined) return null;
  return (
    <section>
      <h3>{t("Google and Outlook")}</h3>
      {sync && (
        <p role={sync === "failed" ? "alert" : "status"}>
          {sync === "success"
            ? t("Calendar updated.")
            : sync === "cancelled"
              ? t("Connection cancelled.")
              : t("The calendar wasn’t updated. Try again.")}
        </p>
      )}
      {!visible ? (
        error === undefined ? (
          <p role="status" className="loading">
            {t("Loading…")}
          </p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t load the calendars.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )
      ) : visible.length ? (
        <>
          <p className="quiet">
            {t(
              "See the events of your main calendar here, without editing them. They update only when you ask.",
            )}
          </p>
          <ul className="bookings">
            {visible.map((source) => (
              <li key={source.provider}>
                <AreaObject name="calendar" />
                <span>
                  <strong>{t(names[source.provider])}</strong>
                  <span className="quiet">
                    {source.synced_at
                      ? t("Updated {day}, {time}", {
                          day: fullDayLabel(
                            localEventDay(source.synced_at, zone),
                          ),
                          time: timeLabel(source.synced_at, zone),
                        })
                      : t("Not connected")}
                  </span>
                </span>
                {source.available && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={
                      source.synced_at
                        ? t("Update {calendar}", {
                            calendar: t(names[source.provider]),
                          })
                        : t("Connect {calendar}", {
                            calendar: t(names[source.provider]),
                          })
                    }
                    onClick={() => void connect(source)}
                  >
                    {source.synced_at ? t("Update") : t("Connect")}
                  </button>
                )}
                {source.synced_at && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={t("Disconnect {name}", {
                      name: t(names[source.provider]),
                    })}
                    onClick={() =>
                      void run(() =>
                        request(`${path}/${source.provider}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                  >
                    {t("Disconnect")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="quiet">
          {t("The connection to Google and Outlook isn’t active here.")}
        </p>
      )}
      <Problem>{problem}</Problem>
    </section>
  );
}

function PeriodFields({
  from,
  through,
  change,
}: {
  from: string;
  through: string;
  change: (from: string, through: string) => void;
}) {
  return (
    <div className="when-fields">
      <label className="field">
        {t("From::day")}
        <input
          className="input"
          type="date"
          required
          value={from}
          onChange={({ target }) => change(target.value, through)}
        />
      </label>
      <label className="field">
        {t("To::day")}
        <input
          className="input"
          type="date"
          required
          min={from}
          value={through}
          onChange={({ target }) => change(from, target.value)}
        />
      </label>
    </div>
  );
}

const span = (from: string, through: string) =>
  isDay(from) && isDay(through)
    ? (Date.parse(through) - Date.parse(from)) / 86400000 + 1
    : 0;

function Export() {
  const { id, today } = useWorkspace();
  const [range, setRange] = useState([today, addDays(today, 27)] as const);
  const [from, through] = range;
  const [problem, setProblem] = useState("");
  const days = span(from, through);
  async function download() {
    setProblem("");
    try {
      const response = await fetch(
        `/api/v1/workspaces/${id}/calendar/export.ics?from=${from}&to=${through}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new ApiError(response.status);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${lowered(t("Calendar"))}-${from}-${through}.ics`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setProblem(t("Couldn’t prepare the file. Try again."));
    }
  }
  return (
    <form
      className="part"
      onSubmit={(event) => {
        event.preventDefault();
        void download();
      }}
    >
      <h3>{t("Download as an ICS file")}</h3>
      <PeriodFields
        {...{ from, through }}
        change={(...next) => setRange(next)}
      />
      {(days < 1 || days > 42) && (
        <p role="status">{t("Choose a period of 42 days at most.")}</p>
      )}
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button" disabled={days < 1 || days > 42}>
          {t("Download")}
        </button>
      </div>
    </form>
  );
}

function Import() {
  const { id, today, refresh } = useWorkspace();
  const [range, setRange] = useState([today, addDays(today, 90)] as const);
  const [endless, setEndless] = useState(false);
  const [from, through] = range;
  const days = span(from, through);
  const invalid = endless && (days < 1 || days > 366);
  const picker = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem } = useAction(refresh);
  async function load(file: File) {
    setDone("");
    setRefused("");
    if (file.size > 65536)
      return setRefused(t("The file is larger than 64 kB."));
    const ics = await file.text();
    const saved = await run(
      () =>
        request<{ created: number; existing: number }>(
          `workspaces/${id}/calendar/import.ics`,
          {
            method: "POST",
            body: JSON.stringify({
              ics,
              ...(endless && { open_series: { from, through } }),
            }),
          },
        ),
      {
        400: msg(
          "The file isn’t valid or has more than 100 events. If an event repeats without an end, set the period below.",
        ),
        409: msg(
          "The file has a different version of an event you already imported.",
        ),
      },
    );
    if (!saved) return;
    const { created, existing } = saved.value;
    setDone(
      [
        created === 1
          ? t("1 event added.")
          : t("{count} events added.", { count: created }),
        existing > 0 && t("Already there: {count}.", { count: existing }),
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return (
    <section className="part">
      <h3>{t("Import an ICS file")}</h3>
      <p className="quiet">
        {t("The events go into your personal calendar, without invitations.")}
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={endless}
          onChange={({ target }) => setEndless(target.checked)}
        />
        <span>{t("It has events that repeat without an end")}</span>
      </label>
      {endless && (
        <PeriodFields
          {...{ from, through }}
          change={(...next) => setRange(next)}
        />
      )}
      {invalid && (
        <p role="status">{t("Choose a period of one year at most.")}</p>
      )}
      <Problem>{refused || problem}</Problem>
      {done && <p role="status">{done}</p>}
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy || invalid}
          onClick={() => picker.current?.click()}
        >
          {t("Choose the file")}
        </button>
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        aria-label={t("ICS file to import")}
        accept=".ics,text/calendar"
        onChange={({ target }) => {
          const file = target.files?.[0];
          target.value = "";
          if (file) void load(file);
        }}
      />
    </section>
  );
}

function Sharing() {
  const { id, revision, refresh } = useWorkspace();
  const path = `workspaces/${id}/calendar`;
  const projects = useResource<
    { project_id: string; name: string; enabled: boolean }[]
  >(path + "/availability-sharing", revision);
  const company = useResource<{ enabled: boolean }>(
    path + "/workspace/availability-sharing",
    revision,
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const scopes = company.data &&
    projects.data && [
      {
        path: "/workspace",
        name: t("Events for the whole workspace"),
        enabled: company.data.enabled,
      },
      ...projects.data.map((project) => ({
        path: "/projects/" + project.project_id,
        name: project.name,
        enabled: project.enabled,
      })),
    ];
  return (
    <section>
      <h3>{t("Who can know when you’re busy")}</h3>
      <p className="quiet">
        {t(
          "Organizers see only that you’re busy at that time, never with what.",
        )}
      </p>
      {scopes ? (
        scopes.map((scope) => (
          <label key={scope.path} className="check">
            <input
              type="checkbox"
              role="switch"
              checked={scope.enabled}
              disabled={busy}
              onChange={({ target }) =>
                void run(() =>
                  request(`${path}${scope.path}/availability-sharing`, {
                    method: "PUT",
                    body: JSON.stringify({ enabled: target.checked }),
                  }),
                )
              }
            />
            <span>{scope.name}</span>
          </label>
        ))
      ) : (
        <p role="status">
          {(projects.error ?? company.error) === undefined
            ? t("Loading…")
            : t("These choices aren’t available now.")}
        </p>
      )}
      {fresh && (
        <FreshSignIn
          reason={t(
            "To change this, you need a recent sign-in with two-step verification. Confirm, then try again.",
          )}
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
    </section>
  );
}
