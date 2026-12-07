import { useEffect, useId, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface Department {
  id: string;
  name: string;
  parent_id: string | null;
  revision: number;
}

function availableParents(departments: Department[], selected: string) {
  const children = new Map<string, string[]>();
  for (const department of departments) {
    if (!department.parent_id) continue;
    const siblings = children.get(department.parent_id) ?? [];
    siblings.push(department.id);
    children.set(department.parent_id, siblings);
  }
  const excluded = new Set([selected]);
  for (const id of excluded) {
    for (const child of children.get(id) ?? []) excluded.add(child);
  }
  return departments.filter(({ id }) => !excluded.has(id));
}

export function WorkspaceDepartments({
  workspace,
  name,
  expire,
}: {
  workspace: string;
  name: string;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/teams/departments";
  const [departments, setDepartments] = useState<Department[] | null>(null);
  const [draft, setDraft] = useState<Department | null>(null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const draftName = useRef<HTMLInputElement>(null);
  const newDepartmentButton = useRef<HTMLButtonElement>(null);
  const activeSave = useRef<AbortController | null>(null);
  const draftId = draft?.id;
  const nameError = useId();
  const duplicateName = Boolean(
    draft &&
    departments?.some(
      ({ id, name }) => id !== draft.id && name === draft.name.trim(),
    ),
  );

  useEffect(() => {
    const abort = new AbortController();
    request<Department[]>(path, { signal: abort.signal }).then(
      (data) => {
        if (!abort.signal.aborted) setDepartments(data);
      },
      (failure) => {
        if (abort.signal.aborted) return;
        setDepartments(null);
        setDraft(null);
        setFresh(false);
        if (failure instanceof ApiError && failure.status === 401) expire();
        else if (failure instanceof ApiError && failure.status === 403)
          setError("Gestione dei dipartimenti non disponibile.");
        else setError("Impossibile caricare i dipartimenti.");
      },
    );
    return () => abort.abort();
  }, [path, expire, reload]);
  useEffect(() => () => activeSave.current?.abort(), []);
  useEffect(() => {
    if (draftId) draftName.current?.focus();
  }, [draftId]);

  function open(department: Department | null) {
    setDraft(
      department ?? {
        id: crypto.randomUUID(),
        name: "",
        parent_id: null,
        revision: 0,
      },
    );
    setFresh(false);
    setConflict(false);
    setError("");
    setMessage("");
  }

  function close() {
    newDepartmentButton.current?.focus();
    setDraft(null);
    setFresh(false);
    setConflict(false);
    setError("");
  }

  async function save() {
    if (
      !draft ||
      activeSave.current ||
      conflict ||
      duplicateName ||
      !draft.name.trim()
    )
      return;
    const abort = new AbortController();
    activeSave.current = abort;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request(path + "/" + draft.id, {
        method: "PUT",
        body: JSON.stringify(draft),
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      setBusy(false);
      close();
      setMessage("Dipartimento salvato.");
      setReload((value) => value + 1);
    } catch (failure) {
      if (abort.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) expire();
      else if (failure instanceof ApiError && failure.status === 428)
        setFresh(true);
      else if (failure instanceof ApiError && failure.status === 403) {
        setDepartments(null);
        setDraft(null);
        setFresh(false);
        setError("Gestione dei dipartimenti non disponibile.");
      } else if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setError("Riapri il dipartimento per caricare i dati aggiornati.");
        setReload((value) => value + 1);
      } else if (failure instanceof ApiError && failure.status === 404) {
        setError("Il dipartimento superiore non è più disponibile.");
        setReload((value) => value + 1);
      } else setError("Impossibile salvare il dipartimento. Riprova.");
    } finally {
      activeSave.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  const names = new Map(departments?.map(({ id, name }) => [id, name]));
  const parents =
    draft && departments ? availableParents(departments, draft.id) : [];

  return (
    <section
      className="member-directory"
      aria-label="Dipartimenti del workspace"
    >
      <h3>Dipartimenti di {name}</h3>
      {!departments && !error && <p role="status">Caricamento dipartimenti…</p>}
      {departments && (
        <>
          <button
            type="button"
            ref={newDepartmentButton}
            className="secondary"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) open(null);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            Nuovo dipartimento
          </button>
          {departments.length ? (
            <ul>
              {departments.map((department) => (
                <li key={department.id}>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => open(department)}
                  >
                    {department.name}
                  </button>
                  <small>
                    {department.parent_id
                      ? "Superiore · " + names.get(department.parent_id)
                      : "Livello principale"}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nessun dipartimento nel workspace.</p>
          )}
        </>
      )}
      {draft && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy || fresh}>
            <legend>Organizzazione del dipartimento</legend>
            <label>
              Nome dipartimento
              <input
                ref={draftName}
                required
                maxLength={100}
                value={draft.name}
                aria-invalid={duplicateName || undefined}
                aria-describedby={duplicateName ? nameError : undefined}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            {duplicateName && (
              <p id={nameError} role="alert">
                Esiste già un dipartimento con questo nome.
              </p>
            )}
            <label>
              Dipartimento superiore
              <select
                value={draft.parent_id ?? ""}
                onChange={(event) =>
                  setDraft({ ...draft, parent_id: event.target.value || null })
                }
              >
                <option value="">Livello principale</option>
                {parents.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="secondary" onClick={close}>
              Annulla
            </button>
            <button
              type="submit"
              className="primary"
              disabled={conflict || duplicateName || !draft.name.trim()}
            >
              Salva dipartimento
            </button>
          </fieldset>
        </form>
      )}
      {fresh && (
        <FreshLogin membership bindSession confirmed={() => setFresh(false)} />
      )}
      {error && <p role="alert">{error}</p>}
      <p role="status">{message}</p>
    </section>
  );
}
