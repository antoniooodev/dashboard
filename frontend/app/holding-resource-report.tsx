import { useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Report = {
  holding_id: string;
  from: string;
  through: string;
  as_of: string;
  workspace_count: string;
  allocation_count: string;
  planned_minutes: string;
};

const metricLabels = {
  workspaces: "Workspace attivi con Progetti",
  allocations: "Allocazioni nel periodo",
  planned_time: "Minuti pianificati sulle allocazioni nel periodo",
};
type Section = keyof typeof metricLabels;
type Template = { revision: number; sections: Section[] };
const defaultSections = Object.keys(metricLabels) as Section[];
const formatCount = new Intl.NumberFormat("it-IT");

export function HoldingResourceReport({
  holding,
  close,
}: {
  holding: { id: string; name: string };
  close: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 7) + "-01");
  const [through, setThrough] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [message, setMessage] = useState("");
  const [template, setTemplate] = useState<Template | null>(null);
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [sections, setSections] = useState(defaultSections);
  const base = "platform/holdings/" + holding.id;
  async function configure(save: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setFresh(false);
    try {
      const next = await request<Template>(
        base + "/dashboard-template",
        save
          ? {
              method: "PUT",
              body: JSON.stringify({ revision: template?.revision, sections }),
            }
          : undefined,
      );
      setTemplate(next);
      setSections(next.sections);
      setEditingTemplate(!save);
      if (save) setMessage("Modello dashboard salvato.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 428) setFresh(true);
      else
        setMessage(
          "Modello dashboard indisponibile. Ricarica e verifica i permessi.",
        );
    } finally {
      setBusy(false);
    }
  }

  async function load(download: boolean) {
    setBusy(true);
    setFresh(false);
    setMessage("");
    try {
      const period = new URLSearchParams({ from, through });
      const result = await request<Report>(
        "platform/holdings/" + holding.id + "/resource-report?" + period,
      );
      setReport(result);
      const layout = await request<Template>(base + "/dashboard-template");
      setTemplate(layout);
      setSections(layout.sections);
      if (download) {
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(result, null, 2)], {
            type: "application/json",
          }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download =
          "allocazioni-holding-" + result.from + "-" + result.through + ".json";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (reason) {
      setReport(null);
      if (reason instanceof ApiError && reason.status === 428) setFresh(true);
      else if (reason instanceof ApiError && reason.status === 400)
        setMessage("Seleziona un intervallo di massimo 366 giorni.");
      else if (reason instanceof ApiError && reason.status === 403)
        setMessage("Accesso al report non disponibile.");
      else setMessage("Impossibile caricare il report.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="settings-group"
      aria-label={"Allocazioni di " + holding.name}
    >
      <h3>Allocazioni di {holding.name}</h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load(false);
        }}
      >
        <fieldset disabled={busy}>
          <legend>Periodo del report</legend>
          <label>
            Dal{" "}
            <input
              required
              type="date"
              value={from}
              max={through}
              onChange={(event) => setFrom(event.target.value)}
            />
          </label>
          <label>
            Al{" "}
            <input
              required
              type="date"
              value={through}
              min={from}
              onChange={(event) => setThrough(event.target.value)}
            />
          </label>
          <button type="submit">Carica report</button>
          {report?.from === from && report.through === through && (
            <button
              type="button"
              className="secondary"
              onClick={() => void load(true)}
            >
              Scarica JSON
            </button>
          )}
        </fieldset>
      </form>
      {report?.from === from && report.through === through && (
        <dl aria-live="polite">
          {(template?.sections ?? defaultSections).map((section) => (
            <div key={section}>
              <dt>{metricLabels[section]}</dt>
              <dd>
                {formatCount.format(
                  BigInt(
                    {
                      workspaces: report.workspace_count,
                      allocations: report.allocation_count,
                      planned_time: report.planned_minutes,
                    }[section],
                  ),
                )}
              </dd>
            </div>
          ))}
          <dt>Aggiornato</dt>
          <dd>
            <time dateTime={report.as_of}>
              {new Date(report.as_of).toLocaleString("it-IT")}
            </time>
          </dd>
        </dl>
      )}
      {editingTemplate && template ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void configure(true);
          }}
        >
          <fieldset disabled={busy}>
            <legend>Modello dashboard holding</legend>
            {defaultSections.map((section) => (
              <label key={section}>
                <input
                  type="checkbox"
                  checked={sections.includes(section)}
                  onChange={(event) =>
                    setSections(
                      event.target.checked
                        ? [...sections, section]
                        : sections.filter((value) => value !== section),
                    )
                  }
                />
                {metricLabels[section]}
              </label>
            ))}
            <button
              className="secondary"
              type="submit"
              disabled={!sections.length}
            >
              Salva modello dashboard
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setEditingTemplate(false)}
            >
              Annulla
            </button>
          </fieldset>
        </form>
      ) : (
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => void configure(false)}
        >
          Configura modello dashboard
        </button>
      )}
      {fresh && (
        <FreshLogin
          newTab
          membership
          description="Conferma l’accesso e carica di nuovo il report."
          confirmed={() => void load(false)}
        />
      )}
      {message && <p role="alert">{message}</p>}
      <button
        className="secondary"
        type="button"
        disabled={busy}
        onClick={close}
      >
        Chiudi report
      </button>
    </section>
  );
}
