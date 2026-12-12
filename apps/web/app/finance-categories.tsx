import { useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

export type FinanceCategories = {
  revision: number;
  categories: string[];
  can_manage: boolean;
};

export function FinanceCategorySettings({
  path,
  policy,
  updated,
  reload,
  expire,
}: {
  path: string;
  policy: FinanceCategories;
  updated: (policy: FinanceCategories) => void;
  reload: () => void;
  expire: () => void;
}) {
  const [draft, setDraft] = useState<{ revision: number; text: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const original = policy.categories.join("\n");
  const text = draft?.text ?? original;
  const stale = Boolean(draft && draft.revision !== policy.revision);

  async function save() {
    if (!draft || stale) return;
    setBusy(true);
    setFresh(false);
    setError("");
    setSaved(false);
    try {
      const current = await request<FinanceCategories>(path, {
        method: "PUT",
        body: JSON.stringify({
          revision: draft.revision,
          categories: draft.text
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        }),
      });
      setDraft(null);
      setSaved(true);
      updated(current);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else if (reason instanceof ApiError && reason.status === 409) {
        setError("Le categorie sono cambiate. Ricaricale prima di salvare.");
        reload();
      } else if (reason instanceof ApiError && reason.status === 403) {
        setError("La delega per modificare le categorie è scaduta.");
        reload();
      } else if (reason instanceof ApiError && reason.status === 400)
        setError(
          "Inserisci fino a 40 categorie distinte, di massimo 120 caratteri ciascuna.",
        );
      else setError("Impossibile salvare le categorie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="settings-group">
      <summary>Categorie di rimborso</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy || stale}>
          <label>
            Una categoria per riga
            <textarea
              value={text}
              maxLength={4840}
              rows={5}
              onChange={(event) => {
                setDraft({
                  text: event.target.value,
                  revision: policy.revision,
                });
                setSaved(false);
              }}
            />
          </label>
          <p>
            Un elenco vuoto consente qualsiasi categoria nelle nuove richieste.
          </p>
          <button type="submit" disabled={text === original}>
            Salva categorie
          </button>
        </fieldset>
        {stale && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setDraft(null);
              setFresh(false);
              setError("");
            }}
          >
            Ricarica categorie
          </button>
        )}
        {fresh && (
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso e salva di nuovo le categorie."
            confirmed={() => void save()}
          />
        )}
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">Categorie salvate.</p>}
      </form>
    </details>
  );
}
