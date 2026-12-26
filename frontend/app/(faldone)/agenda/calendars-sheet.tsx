import { useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { rememberReturn } from "../../sign-in";
import { AreaObject } from "../art";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { addDays, fullDayLabel, isDay, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

interface Source {
  provider: "google" | "microsoft";
  available: boolean;
  synced_at: string | null;
}
const names = { google: "Google Calendar", microsoft: "Outlook" };

/** External calendars, calendar files and what others learn about free time. */
export function CalendarsSheet({ sync }: { sync: string | null }) {
  return (
    <Sheet title="Calendari collegati" kind="Agenda" object="calendar">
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
  return (
    <section>
      <h3>Google e Outlook</h3>
      {sync && (
        <p role={sync === "failed" ? "alert" : "status"}>
          {sync === "success"
            ? "Calendario aggiornato."
            : sync === "cancelled"
              ? "Collegamento annullato."
              : "Il calendario non si è aggiornato. Riprova."}
        </p>
      )}
      {!visible ? (
        error === undefined ? (
          <p role="status">Carico…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a caricare i calendari.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )
      ) : visible.length ? (
        <>
          <p className="quiet">
            Vedi qui gli eventi del tuo calendario principale, senza poterli
            modificare. Si aggiornano solo quando lo chiedi.
          </p>
          <ul className="bookings">
            {visible.map((source) => (
              <li key={source.provider}>
                <AreaObject name="calendar" />
                <span>
                  <strong>{names[source.provider]}</strong>
                  <span className="quiet">
                    {source.synced_at
                      ? `Aggiornato ${fullDayLabel(localEventDay(source.synced_at, zone))}, ${timeLabel(source.synced_at, zone)}`
                      : "Non collegato"}
                  </span>
                </span>
                {source.available && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={
                      (source.synced_at ? "Aggiorna " : "Collega ") +
                      names[source.provider]
                    }
                    onClick={() => void connect(source)}
                  >
                    {source.synced_at ? "Aggiorna" : "Collega"}
                  </button>
                )}
                {source.synced_at && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={"Scollega " + names[source.provider]}
                    onClick={() =>
                      void run(() =>
                        request(`${path}/${source.provider}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                  >
                    Scollega
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="quiet">
          Il collegamento con Google e Outlook non è attivo qui.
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
        Dal
        <input
          className="input"
          type="date"
          required
          value={from}
          onChange={({ target }) => change(target.value, through)}
        />
      </label>
      <label className="field">
        Al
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
      link.download = `agenda-${from}-${through}.ics`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setProblem("Non riesco a preparare il file. Riprova.");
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
      <h3>Scarica in un file ICS</h3>
      <PeriodFields
        {...{ from, through }}
        change={(...next) => setRange(next)}
      />
      {(days < 1 || days > 42) && (
        <p role="status">Scegli un periodo di 42 giorni al massimo.</p>
      )}
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button" disabled={days < 1 || days > 42}>
          Scarica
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
    if (file.size > 65536) return setRefused("Il file supera 64 kB.");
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
        400: "Il file non è valido o contiene più di 100 eventi. Se un evento si ripete senza fine, indica qui sotto il periodo.",
        409: "Il file contiene una versione diversa di un evento già importato.",
      },
    );
    if (!saved) return;
    const { created, existing } = saved.value;
    setDone(
      (created === 1 ? "1 evento aggiunto" : created + " eventi aggiunti") +
        (existing ? `, ${existing} già presenti.` : "."),
    );
  }
  return (
    <section className="part">
      <h3>Importa un file ICS</h3>
      <p className="quiet">
        Gli eventi entrano nella tua agenda personale, senza inviti.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={endless}
          onChange={({ target }) => setEndless(target.checked)}
        />
        <span>Contiene eventi che si ripetono senza fine</span>
      </label>
      {endless && (
        <PeriodFields
          {...{ from, through }}
          change={(...next) => setRange(next)}
        />
      )}
      {invalid && <p role="status">Scegli un periodo di un anno al massimo.</p>}
      <Problem>{refused || problem}</Problem>
      {done && <p role="status">{done}</p>}
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy || invalid}
          onClick={() => picker.current?.click()}
        >
          Scegli il file
        </button>
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="File ICS da importare"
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
        name: "Eventi di tutto il workspace",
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
      <h3>Chi può sapere quando hai impegni</h3>
      <p className="quiet">
        Chi organizza vede solo se in quell’orario hai già un impegno, mai
        quale.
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
            ? "Carico…"
            : "Queste scelte non sono disponibili ora."}
        </p>
      )}
      {fresh && (
        <FreshSignIn
          reason="Per cambiare questa scelta serve un accesso recente con doppia verifica. Conferma, poi ripetila."
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
    </section>
  );
}
