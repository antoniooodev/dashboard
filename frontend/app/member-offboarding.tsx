import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type MemberReference = { id: string; name: string };

interface Preview {
  revision: number;
  fingerprint: string;
  counts: { projects: number; tasks: number; events: number; folders: number };
  eligible: boolean | null;
  blockers: string[];
}

interface CandidatePage {
  members: MemberReference[];
  next: string | null;
}

const blockerLabels: Record<string, string> = {
  successor_unavailable: "Il destinatario deve avere una membership attiva.",
  project_membership:
    "Il destinatario deve appartenere a tutti i progetti coinvolti.",
  calendar_participation:
    "Il destinatario deve partecipare agli eventi da trasferire.",
  calendar_project_manager:
    "Il destinatario deve poter gestire gli eventi di progetto coinvolti.",
  calendar_publisher:
    "Il destinatario deve poter pubblicare gli eventi aziendali coinvolti.",
  modules_unavailable: "Per il trasferimento servono tutti i moduli coinvolti.",
  finance_approvals:
    "Risolvi le approvazioni di spesa assegnate al membro prima della revoca.",
};

const labels = {
  projects: "Progetti",
  tasks: "Attività condivise",
  events: "Eventi in programma",
  folders: "Cartelle aziendali",
};

function SuccessorPicker({
  resourcePath,
  departingId,
  selected,
  select,
  expire,
}: {
  resourcePath: string;
  departingId: string;
  selected: MemberReference | null;
  select: (member: MemberReference | null) => void;
  expire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState<CandidatePage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const active = useRef<AbortController | null>(null);

  const load = useCallback(
    async (name: string, after?: string) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setError(false);
      if (!after) setPage(null);
      try {
        const filter = new URLSearchParams({
          q: name,
          status: "active",
          role: "all",
        });
        if (after) filter.set("after", after);
        const result = await request<CandidatePage>(
          resourcePath + "?" + filter,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const candidates = result.members.filter(
          ({ id }) => id !== departingId,
        );
        setPage((previous) => ({
          members:
            after && previous
              ? [...previous.members, ...candidates]
              : candidates,
          next: result.next,
        }));
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [departingId, expire, resourcePath],
  );

  useEffect(() => {
    void load("");
    return () => active.current?.abort();
  }, [load]);

  const candidates = page?.members ?? [];
  const options =
    selected && !candidates.some(({ id }) => id === selected.id)
      ? [selected, ...candidates]
      : candidates;

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const name = query.trim();
          setApplied(name);
          void load(name);
        }}
      >
        <label>
          Cerca destinatario
          <input
            type="search"
            value={query}
            maxLength={160}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button type="submit" className="secondary" disabled={busy}>
          Cerca
        </button>
      </form>
      {busy && <p role="status">Ricerca dei destinatari…</p>}
      {error && (
        <p role="alert">
          Impossibile caricare i destinatari. Riprova con Cerca.
        </p>
      )}
      {page && options.length === 0 && !busy && (
        <p role="status">Nessun altro membro trovato in questa pagina.</p>
      )}
      {options.length > 0 && (
        <label>
          Destinatario delle risorse
          <select
            value={selected?.id ?? ""}
            onChange={(event) => {
              select(
                options.find(({ id }) => id === event.target.value) ?? null,
              );
            }}
          >
            <option value="">Seleziona un membro</option>
            {options.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name} · {candidate.id.slice(-8)}
              </option>
            ))}
          </select>
        </label>
      )}
      {page?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void load(applied, page.next ?? undefined)}
        >
          Mostra altri destinatari
        </button>
      )}
    </>
  );
}

export function MemberOffboarding({
  member,
  resourcePath,
  expire,
  close,
  complete,
}: {
  member: MemberReference;
  resourcePath: string;
  expire: () => void;
  close: () => void;
  complete: (transferred: boolean) => void;
}) {
  const [selected, setSelected] = useState<MemberReference | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [refresh, setRefresh] = useState(0);
  const active = useRef<AbortController | null>(null);
  const entry = useRef<HTMLLegendElement>(null);
  const receipt = useRef<{ body: string; key: string } | null>(null);
  const path = resourcePath + "/" + member.id + "/offboarding";
  const candidate = selected?.id ?? null;

  useEffect(() => entry.current?.focus(), []);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setReviewed(null);
    setProblem(null);
    const target = candidate
      ? path + "?" + new URLSearchParams({ successor: candidate })
      : path;
    void request<Preview>(target, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setPreview(result);
          setReviewed(candidate);
          if (
            candidate &&
            Object.values(result.counts).every((count) => count === 0)
          )
            setSelected(null);
        }
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        const status = failure instanceof ApiError ? failure.status : 500;
        if (status === 401) expire();
        else setProblem(status);
        setPreview(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [candidate, expire, path, refresh]);

  const hasResources =
    preview && Object.values(preview.counts).some((count) => count > 0);
  const canConfirm = Boolean(
    preview &&
    (hasResources
      ? preview.eligible
      : preview.blockers.length === 0 && !candidate) &&
    candidate === reviewed &&
    !loading &&
    problem !== 428 &&
    problem !== 403 &&
    problem !== 404,
  );
  const retryPreview = () => setRefresh((value) => value + 1);

  async function submit() {
    const signal = active.current?.signal;
    if (!canConfirm || !preview || saving || !signal || signal.aborted) return;
    const body = JSON.stringify({
      successor_id: candidate,
      revision: preview.revision,
      fingerprint: preview.fingerprint,
    });
    if (receipt.current?.body !== body)
      receipt.current = { body, key: crypto.randomUUID() };
    setProblem(null);
    setMessage("");
    setSaving(true);
    try {
      await request(path, {
        method: "PUT",
        body,
        headers: { "Idempotency-Key": receipt.current.key },
        signal,
      });
      if (!signal.aborted) complete(Boolean(hasResources));
    } catch (failure) {
      if (signal.aborted) return;
      const status = failure instanceof ApiError ? failure.status : 500;
      if (status === 401) expire();
      else if (status === 409 || status === 422) {
        setMessage(
          "Le condizioni sono cambiate. Verifica l’anteprima aggiornata.",
        );
        retryPreview();
      } else {
        setProblem(status);
        if (status === 403 || status === 404) setPreview(null);
      }
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return (
    <fieldset disabled={saving}>
      <legend ref={entry} tabIndex={-1}>
        Passaggio di consegne per {member.name}
      </legend>
      <p>
        La revoca riguarda il workspace selezionato. Il trasferimento riguarda
        le risorse aziendali indicate.
      </p>
      {loading && <p role="status">Caricamento anteprima…</p>}
      {message && <p role="status">{message}</p>}
      {problem === 428 ? (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={retryPreview}
            description="Conferma l’accesso con autenticazione a più fattori per continuare."
          />
          <button type="button" className="secondary" onClick={retryPreview}>
            Aggiorna dopo la verifica
          </button>
        </>
      ) : (
        problem !== null && (
          <>
            <p role="alert">
              {problem === 403 || problem === 404
                ? "Il passaggio di consegne non è più disponibile per questo membro."
                : problem === 409
                  ? "Il membro non è più disponibile per il passaggio di consegne."
                  : preview
                    ? "Impossibile confermare l’operazione. Riprova."
                    : "Impossibile caricare l’anteprima."}
            </p>
            {problem >= 500 && !preview && (
              <button
                type="button"
                className="secondary"
                onClick={retryPreview}
              >
                Ricarica anteprima
              </button>
            )}
          </>
        )
      )}
      {preview && problem !== 428 && (
        <>
          <dl aria-label="Risorse aziendali da trasferire">
            {Object.entries(labels).map(([type, label]) => (
              <div key={type}>
                <dt>{label}</dt>
                <dd>{preview.counts[type as keyof typeof labels]}</dd>
              </div>
            ))}
          </dl>
          {hasResources ? (
            <SuccessorPicker
              resourcePath={resourcePath}
              departingId={member.id}
              selected={selected}
              select={(next) => {
                setMessage("");
                setSelected(next);
              }}
              expire={expire}
            />
          ) : (
            !loading &&
            preview.blockers.length === 0 && (
              <p>Nessuna risorsa aziendale da trasferire.</p>
            )
          )}
          {!loading && preview.blockers.length > 0 && (
            <ul aria-label="Condizioni da risolvere">
              {Array.from(
                new Set(
                  preview.blockers.map(
                    (blocker) =>
                      blockerLabels[blocker] ??
                      "Il passaggio di consegne richiede un ulteriore intervento.",
                  ),
                ),
              ).map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          )}
          {canConfirm && selected && (
            <p>
              Destinatario: <strong>{selected?.name}</strong> ·{" "}
              <span className="offboarding-account-id">{selected?.id}</span>
            </p>
          )}
          {(hasResources || (!loading && preview.blockers.length === 0)) && (
            <button
              type="button"
              className="danger"
              disabled={!canConfirm}
              onClick={() => void submit()}
            >
              {saving
                ? "Revoca in corso…"
                : hasResources
                  ? "Conferma revoca e trasferimento"
                  : "Conferma revoca"}
            </button>
          )}
        </>
      )}
      <button type="button" className="secondary" onClick={close}>
        Annulla passaggio di consegne
      </button>
    </fieldset>
  );
}
