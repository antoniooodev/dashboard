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
          <dt>Workspace attivi con Progetti</dt>
          <dd>{formatCount.format(BigInt(report.workspace_count))}</dd>
          <dt>Allocazioni nel periodo</dt>
          <dd>{formatCount.format(BigInt(report.allocation_count))}</dd>
          <dt>Minuti pianificati sulle allocazioni nel periodo</dt>
          <dd>{formatCount.format(BigInt(report.planned_minutes))}</dd>
          <dt>Aggiornato</dt>
          <dd>
            <time dateTime={report.as_of}>
              {new Date(report.as_of).toLocaleString("it-IT")}
            </time>
          </dd>
        </dl>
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
