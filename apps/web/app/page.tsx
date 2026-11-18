"use client";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Boxes,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ClipboardList,
  Compass,
  FolderClosed,
  FolderKanban,
  Layers3,
  LayoutDashboard,
  ListChecks,
  LoaderCircle,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { ActivityPanel } from "./activity";
import {
  ApiError,
  displayDay,
  localDate,
  request,
  type Profile,
  type Overview,
  type Project,
  type Task,
} from "./model";

const pages = [
  ["Panoramica", LayoutDashboard],
  ["Progetti", FolderKanban],
  ["Le mie attività", ListChecks],
  ["Agenda", CalendarDays],
] as const;
type Page = (typeof pages)[number][0];
type Modal = "task" | "project" | "search" | null;
const projectIcons = {
  violet: Layers3,
  blue: Boxes,
  amber: Sparkles,
  teal: Compass,
};
function ProjectIcon({ p }: { p: Project }) {
  const Icon =
    projectIcons[p.color as keyof typeof projectIcons] || FolderClosed;
  return (
    <span className={"project-icon " + p.color}>
      <Icon size={19} />
    </span>
  );
}
let firstVisit: Promise<Profile> | undefined;
async function loadProfile() {
  try {
    return await request<Profile>("me");
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 401) throw e;
    const mode = await request<{ local: boolean }>("auth/mode");
    if (!mode.local || sessionStorage.getItem("signed-out")) throw e;
    await request("auth/local", { method: "POST" });
    return request<Profile>("me");
  }
}
function Overlay({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={close} aria-label="Chiudi">
            <X size={19} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
export default function Dashboard() {
  const [profile, setProfile] = useState<Profile | null>(null),
    [auth, setAuth] = useState<"loading" | "ready" | "login" | "failed">(
      "loading",
    );
  const [workspace, setWorkspace] = useState(""),
    [page, setPage] = useState<Page>("Panoramica"),
    [data, setData] = useState<Overview | null>(null);
  const [modal, setModal] = useState<Modal>(null),
    [nav, setNav] = useState(false),
    [dark, setDark] = useState(false),
    [project, setProject] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState("Aperte"),
    [query, setQuery] = useState(""),
    [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    setDark(
      localStorage.getItem("theme") === "dark" ||
        (!localStorage.getItem("theme") &&
          matchMedia("(prefers-color-scheme: dark)").matches),
    );
    let active = true;
    firstVisit ??= loadProfile();
    firstVisit.then(
      (p) => {
        if (!active) return;
        setProfile(p);
        const wanted = new URLSearchParams(location.search).get("w");
        setWorkspace(
          p.workspaces.find((w) => w.id === wanted)?.id ||
            p.workspaces[0]?.id ||
            "",
        );
        setAuth("ready");
      },
      (e) => {
        if (active)
          setAuth(
            e instanceof ApiError && e.status === 401 ? "login" : "failed",
          );
      },
    );
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    if (!workspace) return;
    const abort = new AbortController();
    request<Overview>("workspaces/" + workspace + "/overview", {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) setData(result);
      },
      (e) => {
        if (abort.signal.aborted) return;
        setData(null);
        if (e instanceof ApiError && e.status === 401) setAuth("login");
        else
          setError(
            "Impossibile caricare questo workspace. Verifica la connessione e i permessi.",
          );
      },
    );
    return () => abort.abort();
  }, [workspace, refresh]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k" && data) {
        e.preventDefault();
        setQuery("");
        setModal("search");
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [data]);
  function navigate(next: Page, id = "") {
    setPage(next);
    setProject(id);
    setNav(false);
    setModal(null);
    setQuery("");
    window.scrollTo(0, 0);
  }
  function switchWorkspace(id: string) {
    generation.current++;
    setWorkspace(id);
    setData(null);
    setError("");
    setBusy(false);
    navigate("Panoramica");
    history.replaceState(null, "", "?w=" + id);
  }
  function theme() {
    localStorage.setItem("theme", dark ? "light" : "dark");
    setDark(!dark);
  }
  async function mutate(route: string, payload: object, method = "POST") {
    const scope = generation.current;
    setBusy(true);
    setError("");
    try {
      await request("workspaces/" + workspace + "/" + route, {
        method,
        body: JSON.stringify(payload),
      });
      if (scope === generation.current) {
        setModal(null);
        setRefresh((r) => r + 1);
      }
    } catch (e) {
      if (scope !== generation.current) return;
      if (e instanceof ApiError && e.status === 401) setAuth("login");
      else if (e instanceof ApiError && e.status === 409) {
        setError("L’attività è cambiata. Controlla la versione aggiornata.");
        setRefresh((r) => r + 1);
      } else setError("Operazione non riuscita. Verifica i dati e riprova.");
    } finally {
      if (scope === generation.current) setBusy(false);
    }
  }
  async function logout() {
    try {
      await request("auth/logout", { method: "POST" });
      sessionStorage.setItem("signed-out", "1");
      firstVisit = undefined;
      location.assign("/");
    } catch {
      setError("Disconnessione non riuscita. Riprova.");
    }
  }
  async function login() {
    try {
      const { local } = await request<{ local: boolean }>("auth/mode");
      if (!local) {
        location.assign("/api/v1/auth/login");
        return;
      }
      sessionStorage.removeItem("signed-out");
      firstVisit = undefined;
      location.reload();
    } catch {
      setAuth("failed");
    }
  }
  if (auth !== "ready")
    return (
      <main className="entry">
        <div className="brand">
          <b>
            <Layers3 />
          </b>
          forma<span>.</span>
        </div>
        {auth === "loading" ? (
          <p role="status">
            <LoaderCircle className="spin" /> Apertura workspace…
          </p>
        ) : auth === "login" ? (
          <>
            <h1>Accedi al workspace</h1>
            <button className="primary" onClick={login}>
              Accedi <ArrowRight size={16} />
            </button>
          </>
        ) : (
          <>
            <p role="alert">Servizio temporaneamente non disponibile.</p>
            <button onClick={() => location.reload()}>Riprova</button>
          </>
        )}
      </main>
    );
  const projects = data?.projects || [],
    tasks = data?.tasks || [],
    byId = new Map(projects.map((p) => [p.id, p]));
  const active = profile?.workspaces.find((w) => w.id === workspace);
  const total = projects.reduce((n, p) => n + p.total, 0),
    done = projects.reduce((n, p) => n + p.completed, 0);
  const due = tasks.filter((t) => !t.done),
    today = localDate(),
    weekEnd = new Date();
  weekEnd.setDate(weekEnd.getDate() + 6);
  const selected = byId.get(project),
    scoped = tasks.filter((t) => !project || t.project_id === project);
  const searched = query.trim().toLocaleLowerCase("it");
  const searchTasks = tasks.filter((t) =>
    t.title.toLocaleLowerCase("it").includes(searched),
  );
  function taskRow(t: Task) {
    return (
      <div className={"task-row " + (t.done ? "done" : "")} key={t.id}>
        <button
          className="check"
          disabled={busy}
          aria-label={(t.done ? "Riapri " : "Completa ") + t.title}
          onClick={() =>
            mutate(
              "tasks/" + t.id,
              { done: !t.done, version: t.version },
              "PATCH",
            )
          }
        >
          {t.done && <Check size={14} />}
        </button>
        <div className="row-body">
          <strong>{t.title}</strong>
          <small>
            {byId.get(t.project_id)?.name} <span>·</span> {displayDay(t.due)}
          </small>
        </div>
        <span className={"priority " + t.priority}>{t.priority}</span>
      </div>
    );
  }
  function projectRow(p: Project) {
    const progress = p.total ? Math.round((p.completed / p.total) * 100) : 0;
    return (
      <button
        className="project-row"
        key={p.id}
        onClick={() => navigate("Le mie attività", p.id)}
      >
        <ProjectIcon p={p} />
        <div className="row-body">
          <strong>{p.name}</strong>
          <small>{p.category}</small>
        </div>
        <div className="progress">
          <span>{progress}%</span>
          <i>
            <b className={p.color} style={{ width: progress + "%" }} />
          </i>
        </div>
        <ChevronRight size={15} />
      </button>
    );
  }
  function agendaRow(t: Task) {
    const dt = new Date(t.due + "T12:00:00");
    return (
      <button
        key={t.id}
        className="agenda-row"
        onClick={() => {
          navigate("Le mie attività", t.project_id);
          setFilter("Aperte");
        }}
      >
        <span className={"date-tile " + (t.due === today ? "current" : "")}>
          <small>
            {dt
              .toLocaleDateString("it-IT", { month: "short" })
              .replace(".", "")}
          </small>
          <b>{dt.getDate()}</b>
        </span>
        <div className="row-body">
          <strong>{t.title}</strong>
          <small>
            <i className={"dot " + byId.get(t.project_id)?.color} />
            {byId.get(t.project_id)?.name}
          </small>
        </div>
      </button>
    );
  }
  function more(label: string, next: Page) {
    return (
      <button className="text-btn" onClick={() => navigate(next)}>
        {label}
        <ArrowRight size={14} />
      </button>
    );
  }
  return (
    <div className="shell">
      {nav && (
        <button
          className="scrim"
          aria-label="Chiudi navigazione"
          onClick={() => setNav(false)}
        />
      )}
      <aside className={nav ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <b>
            <Layers3 strokeWidth={2.5} />
          </b>
          forma<span>.</span>
        </div>
        <div className="workspace">
          <span className="workspace-avatar">
            {active?.name.charAt(0) || "W"}
          </span>
          <div>
            <small>Workspace</small>
            <strong>{active?.name || "Nessun workspace"}</strong>
          </div>
          <ChevronDown size={15} />
          <select
            aria-label="Cambia workspace"
            value={workspace}
            onChange={(e) => switchWorkspace(e.target.value)}
          >
            {profile?.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </div>
        <div className="nav-label">Workspace</div>
        <nav aria-label="Navigazione principale">
          {pages.map(([title, Icon]) => (
            <button
              key={title}
              aria-current={page === title ? "page" : undefined}
              className={page === title ? "selected" : ""}
              onClick={() => navigate(title)}
            >
              <Icon size={18} />
              {title}
            </button>
          ))}
        </nav>
        {projects.length > 0 && (
          <>
            <div className="nav-label project-label">
              I progetti
              <button
                aria-label="Crea progetto"
                onClick={() => {
                  setNav(false);
                  setModal("project");
                }}
              >
                <Plus size={15} />
              </button>
            </div>
            <nav className="project-nav">
              {projects.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  onClick={() => navigate("Le mie attività", p.id)}
                >
                  <i className={"dot " + p.color} />
                  {p.name}
                </button>
              ))}
            </nav>
          </>
        )}
        <div className="side-bottom">
          <button onClick={theme}>
            {dark ? <Sun size={17} /> : <Moon size={17} />}Tema{" "}
            {dark ? "chiaro" : "scuro"}
          </button>
          <div className="profile">
            <span className="avatar">
              {profile?.name.slice(0, 2).toUpperCase()}
            </span>
            <div>
              <strong>{profile?.name}</strong>
              <small>Account personale</small>
            </div>
            <button aria-label="Esci" title="Esci" onClick={logout}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <div className="surface">
        <header className="topbar">
          <button
            className="menu-icon"
            onClick={() => setNav(true)}
            aria-label="Apri navigazione"
          >
            <Menu size={20} />
          </button>
          <div className="crumb">
            <Layers3 size={15} />
            <span>{active?.name}</span>
            <ChevronRight size={13} />
            <b>{page}</b>
          </div>
          <button
            aria-label="Cerca nel workspace"
            className="search-trigger"
            disabled={!data}
            onClick={() => {
              setQuery("");
              setModal("search");
            }}
          >
            <Search size={16} />
            <span>Cerca nel workspace</span>
            <kbd>⌘ K</kbd>
          </button>
        </header>
        <main className="content">
          <div className="page-heading">
            <div>
              <div className="dayline">
                <i />
                {new Date().toLocaleDateString("it-IT", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })}
              </div>
              <h1>
                {selected && page === "Le mie attività" ? selected.name : page}
              </h1>
              <p>
                {page === "Panoramica"
                  ? "Progetti, attività e scadenze del tuo workspace."
                  : page === "Agenda"
                    ? "Le prossime scadenze delle tue attività."
                    : page === "Progetti"
                      ? "Avanzamento delle tue attività per progetto."
                      : selected
                        ? "Le tue attività in questo progetto."
                        : "Gestisci le attività assegnate a te."}
              </p>
            </div>
            {data && (
              <button
                className="primary"
                onClick={() =>
                  setModal(
                    page === "Progetti" || !projects.length
                      ? "project"
                      : "task",
                  )
                }
              >
                <Plus size={17} />
                {page === "Progetti" || !projects.length
                  ? "Nuovo progetto"
                  : "Nuova attività"}
              </button>
            )}
          </div>
          {error && !modal && (
            <div role="alert" className="error">
              {error}{" "}
              <button
                onClick={() => {
                  setError("");
                  setRefresh((r) => r + 1);
                }}
              >
                Aggiorna
              </button>
            </div>
          )}
          {!workspace ? (
            <p>Nessuna membership attiva.</p>
          ) : !data && !error ? (
            <p role="status">Caricamento dei dati…</p>
          ) : null}
          {data && page === "Panoramica" && (
            <>
              <div className="metrics">
                {(
                  [
                    [
                      FolderKanban,
                      "Progetti",
                      projects.length,
                      "Nel workspace",
                      "violet",
                    ],
                    [
                      ClipboardList,
                      "Attività aperte",
                      total - done,
                      "Da completare",
                      "blue",
                    ],
                    [
                      CircleCheck,
                      "Completate",
                      done,
                      "Attività personali",
                      "teal",
                    ],
                    [
                      CalendarDays,
                      "In scadenza",
                      due.filter(
                        (t) => t.due >= today && t.due <= localDate(weekEnd),
                      ).length,
                      "Nei prossimi 7 giorni",
                      "amber",
                    ],
                  ] as const
                ).map(([Icon, label, value, detail, color]) => (
                  <div className="metric" key={label}>
                    <div>
                      <span className={"metric-icon " + color}>
                        <Icon size={17} />
                      </span>
                      <span>{label}</span>
                    </div>
                    <strong>{value}</strong>
                    <small>{detail}</small>
                  </div>
                ))}
              </div>
              <div className="grid">
                <ActivityPanel days={data.trend} />
                <section className="card">
                  <header className="card-header">
                    <h2>
                      <CalendarDays />
                      In agenda
                    </h2>
                    {more("Agenda", "Agenda")}
                  </header>
                  <div className="list">
                    {due.slice(0, 3).map(agendaRow)}
                    {!due.length && (
                      <p className="empty">Nessuna scadenza aperta.</p>
                    )}
                  </div>
                </section>
                <section className="card">
                  <header className="card-header">
                    <h2>
                      <FolderKanban />
                      Progetti
                    </h2>
                    {more("Tutti", "Progetti")}
                  </header>
                  <div className="list">
                    {projects.slice(0, 4).map(projectRow)}
                    {!projects.length && (
                      <p className="empty">
                        Crea il primo progetto del workspace.
                      </p>
                    )}
                  </div>
                </section>
                <section className="card">
                  <header className="card-header">
                    <h2>
                      <ListChecks />
                      Le mie attività
                    </h2>
                    {more("Tutte", "Le mie attività")}
                  </header>
                  <div className="list">
                    {due.slice(0, 4).map(taskRow)}
                    {!due.length && (
                      <p className="empty">
                        Tutte le attività sono completate.
                      </p>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
          {data && page === "Progetti" && (
            <section className="card list">
              {projects.map(projectRow)}
              {!projects.length && (
                <p className="empty">Nessun progetto presente.</p>
              )}
            </section>
          )}
          {data && page === "Agenda" && (
            <section className="card list">
              {due.map(agendaRow)}
              {!due.length && <p className="empty">Nessuna scadenza aperta.</p>}
            </section>
          )}
          {data && page === "Le mie attività" && (
            <section className="card">
              <div className="tabs">
                {["Aperte", "Completate", "Tutte"].map((s) => (
                  <button
                    aria-pressed={s === filter}
                    onClick={() => setFilter(s)}
                    key={s}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <div className="list">
                {scoped
                  .filter(
                    (t) =>
                      filter === "Tutte" ||
                      t.done === (filter === "Completate"),
                  )
                  .map(taskRow)}
                {!scoped.some(
                  (t) =>
                    filter === "Tutte" || t.done === (filter === "Completate"),
                ) && <p className="empty">Nessuna attività in questa vista.</p>}
              </div>
            </section>
          )}
        </main>
      </div>
      {modal && data && (
        <Overlay
          title={
            modal === "task"
              ? "Nuova attività"
              : modal === "project"
                ? "Nuovo progetto"
                : "Cerca nel workspace"
          }
          close={() => setModal(null)}
        >
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {modal === "search" ? (
            <>
              <label className="search-field">
                <Search size={18} />
                <input
                  aria-label="Cerca progetti o attività"
                  autoFocus
                  placeholder="Cerca progetti o attività…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="results">
                {projects
                  .filter((p) =>
                    p.name.toLocaleLowerCase("it").includes(searched),
                  )
                  .map(projectRow)}
                {searchTasks.slice(0, 30).map(taskRow)}
                {!projects.some((p) =>
                  p.name.toLocaleLowerCase("it").includes(searched),
                ) &&
                  !searchTasks.length && <p>Nessun risultato.</p>}
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                void mutate(modal === "project" ? "projects" : "tasks", fields);
              }}
            >
              <label>
                {modal === "project" ? "Nome progetto" : "Titolo attività"}
                <input
                  name={modal === "project" ? "name" : "title"}
                  autoFocus
                  required
                  maxLength={modal === "project" ? 100 : 160}
                />
              </label>
              {modal === "project" ? (
                <>
                  <label>
                    Area
                    <input name="category" required maxLength={60} />
                  </label>
                  <label>
                    Colore
                    <select name="color">
                      <option value="violet">Viola</option>
                      <option value="blue">Blu</option>
                      <option value="teal">Verde</option>
                      <option value="amber">Ambra</option>
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <label>
                    Progetto
                    <select
                      name="project_id"
                      defaultValue={project || projects[0]?.id}
                      required
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="form-pair">
                    <label>
                      Scadenza
                      <input
                        type="date"
                        name="due"
                        defaultValue={today}
                        required
                      />
                    </label>
                    <label>
                      Priorità
                      <select name="priority" defaultValue="Media">
                        <option>Alta</option>
                        <option>Media</option>
                        <option>Bassa</option>
                      </select>
                    </label>
                  </div>
                </>
              )}
              <footer>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setModal(null)}
                >
                  Annulla
                </button>
                <button className="primary" disabled={busy}>
                  {busy
                    ? "Salvataggio…"
                    : modal === "project"
                      ? "Crea progetto"
                      : "Crea attività"}
                </button>
              </footer>
            </form>
          )}
        </Overlay>
      )}
    </div>
  );
}
