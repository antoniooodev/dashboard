import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";
const labels = {
  project_guests: "Accessi ospite ai progetti",
  project_dashboard_templates: "Modelli dashboard di progetto",
};
type Feature = {
  feature: keyof typeof labels;
  revision: number;
  enabled: boolean;
};

export function WorkspaceFeatureSettings({
  path,
  changed,
}: {
  path: string;
  changed: () => void;
}) {
  const [features, setFeatures] = useState<Feature[]>([]);
  const [error, setError] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Feature | null>(null);
  const [generation, reload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<{ features: Feature[] }>(path, { signal: abort.signal }).then(
      (data) => {
        if (!abort.signal.aborted) {
          setFeatures(data.features);
          setBusy(false);
        }
      },
      (reason) => {
        if (!abort.signal.aborted) {
          setBusy(false);
          setError(reason instanceof ApiError ? reason.status : 500);
        }
      },
    );
    return () => abort.abort();
  }, [path, generation]);

  async function save(flag: Feature) {
    setBusy(true);
    setError(0);
    setMessage("");
    setPending(null);
    try {
      const updated = await request<Feature>(path + "/" + flag.feature, {
        method: "PUT",
        body: JSON.stringify({
          revision: flag.revision,
          enabled: !flag.enabled,
        }),
      });
      setFeatures((before) =>
        before.map((item) =>
          item.feature === updated.feature ? updated : item,
        ),
      );
      setMessage(
        updated.enabled
          ? "Funzionalità attivata."
          : "Funzionalità disattivata.",
      );
      changed();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.status : 500);
      if (reason instanceof ApiError && reason.status === 409)
        reload((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="settings-group"
      aria-labelledby="workspace-project-features"
    >
      <h3 id="workspace-project-features">Funzionalità di Progetti</h3>
      {features.map((flag) => (
        <div key={flag.feature} className="settings-row">
          <span>{labels[flag.feature]}</span>
          <button
            type="button"
            className="secondary"
            disabled={busy || error === 428 || pending !== null}
            aria-label={
              (flag.enabled ? "Disattiva " : "Attiva ") + labels[flag.feature]
            }
            onClick={() => setPending(flag)}
          >
            {flag.enabled ? "Disattiva" : "Attiva"}
          </button>
        </div>
      ))}
      {pending && (
        <fieldset className="settings-confirm">
          <legend>
            {pending.enabled ? "Disattivare" : "Attivare"}{" "}
            {labels[pending.feature]}?
          </legend>
          <button
            type="button"
            className="secondary"
            onClick={() => setPending(null)}
          >
            Annulla
          </button>
          <button type="button" onClick={() => void save(pending)}>
            Conferma
          </button>
        </fieldset>
      )}
      {error === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => {
            setError(0);
            reload((value) => value + 1);
          }}
        />
      ) : (
        error !== 0 && <p role="alert">Funzionalità indisponibili.</p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
