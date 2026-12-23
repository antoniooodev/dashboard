"use client";

import { useEffect, useState } from "react";
import { ApiError, displayDay, request } from "./model";
import { FreshLogin } from "./project-team";

type Allocation = { minutes: number; starts_on: string; ends_on: string };
type Plan = {
  revision: number;
  budget: { amount: string; currency: string } | null;
  roster: { id: string; name: string; allocation: Allocation | null }[];
};
type Change =
  | { budget: Plan["budget"] }
  | { allocation: { member_id: string } & (Allocation | { minutes: null }) };

export function ProjectPlanning({
  path,
  expire,
}: {
  path: string;
  expire: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="detail-disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Budget e risorse</summary>
      {open && <PlanningForm path={path} expire={expire} />}
    </details>
  );
}

function PlanningForm({ path, expire }: { path: string; expire: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [selected, setSelected] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void request<Plan>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setPlan(result);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError("Pianificazione non disponibile.");
      },
    );
    return () => abort.abort();
  }, [path, expire, attempt]);

  async function save(change: Change) {
    if (!plan || busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      setPlan(
        await request<Plan>(path, {
          method: "PUT",
          body: JSON.stringify({ ...change, revision: plan.revision }),
        }),
      );
      setMessage("Pianificazione salvata.");
    } catch (failure) {
      if (failure instanceof ApiError) {
        if (failure.status === 401) return expire();
        if (failure.status === 428) return setFresh(true);
        if (failure.status === 409) {
          setError(
            "La pianificazione è cambiata. Ricaricala prima di salvare.",
          );
          return;
        }
        if (failure.status === 404) {
          setError(
            "Il progetto o la persona selezionata non è più disponibile.",
          );
          return;
        }
        if (failure.status === 400) {
          setError("Verifica l’importo, la valuta o le date inserite.");
          return;
        }
      }
      setError("Impossibile salvare la pianificazione.");
    } finally {
      setBusy(false);
    }
  }

  const person = plan?.roster.find(({ id }) => id === selected);
  const assigned = plan?.roster.filter(({ allocation }) => allocation) ?? [];
  return (
    <div className="project-planning">
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError("");
              setPlan(null);
              setAttempt(attempt + 1);
            }}
          >
            Ricarica pianificazione
          </button>
        </p>
      )}
      {!plan && !error && <p role="status">Caricamento pianificazione…</p>}
      {plan && (
        <>
          <form
            key={JSON.stringify(plan.budget)}
            aria-label="Budget del progetto"
            onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              void save({
                budget: {
                  amount: String(fields.get("amount")).replace(",", "."),
                  currency: String(fields.get("currency")).toUpperCase(),
                },
              });
            }}
          >
            <label>
              Budget pianificato
              <input
                name="amount"
                inputMode="decimal"
                pattern="[0-9]+([.,][0-9]+)?"
                required
                maxLength={23}
                defaultValue={plan.budget?.amount ?? ""}
              />
            </label>
            <label>
              Valuta ISO
              <input
                name="currency"
                autoCapitalize="characters"
                pattern="[A-Za-z]{3}"
                required
                maxLength={3}
                defaultValue={plan.budget?.currency ?? ""}
              />
            </label>
            <div className="toolbar">
              <button
                type="submit"
                className="secondary"
                disabled={busy || fresh}
              >
                Salva budget
              </button>
              {plan.budget && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || fresh}
                  onClick={() => void save({ budget: null })}
                >
                  Rimuovi budget
                </button>
              )}
            </div>
          </form>
          <section aria-label="Allocazioni del progetto">
            <h4>Allocazioni</h4>
            {assigned.length ? (
              <ul>
                {assigned.map(
                  ({ id, name, allocation }) =>
                    allocation && (
                      <li key={id}>
                        {name} · {allocation.minutes} min ·{" "}
                        {displayDay(allocation.starts_on)}–
                        {displayDay(allocation.ends_on)}
                      </li>
                    ),
                )}
              </ul>
            ) : (
              <p>Nessuna allocazione salvata.</p>
            )}
            <label>
              Persona da assegnare
              <select
                value={person?.id ?? ""}
                onChange={(event) => setSelected(event.target.value)}
                disabled={busy || fresh}
              >
                <option value="">Seleziona una persona</option>
                {plan.roster.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {person && (
              <form
                key={person.id + JSON.stringify(person.allocation)}
                aria-label="Allocazione della persona"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void save({
                    allocation: {
                      member_id: person.id,
                      minutes: Number(fields.get("minutes")),
                      starts_on: String(fields.get("starts_on")),
                      ends_on: String(fields.get("ends_on")),
                    },
                  });
                }}
              >
                <label>
                  Minuti assegnati
                  <input
                    name="minutes"
                    type="number"
                    min={1}
                    max={2147483647}
                    required
                    defaultValue={person.allocation?.minutes}
                  />
                </label>
                <label>
                  Inizio allocazione
                  <input
                    name="starts_on"
                    type="date"
                    required
                    defaultValue={person.allocation?.starts_on}
                  />
                </label>
                <label>
                  Fine allocazione
                  <input
                    name="ends_on"
                    type="date"
                    required
                    defaultValue={person.allocation?.ends_on}
                  />
                </label>
                <div className="toolbar">
                  <button
                    type="submit"
                    className="secondary"
                    disabled={busy || fresh}
                  >
                    Salva allocazione
                  </button>
                  {person.allocation && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy || fresh}
                      onClick={() =>
                        void save({
                          allocation: { member_id: person.id, minutes: null },
                        })
                      }
                    >
                      Rimuovi allocazione
                    </button>
                  )}
                </div>
              </form>
            )}
          </section>
        </>
      )}
      {fresh && (
        <FreshLogin
          newTab
          description="Conferma l’accesso e salva di nuovo la pianificazione."
          confirmed={() => setFresh(false)}
        />
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
