"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Bell,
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
  NotebookPen,
  Files,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { WorkspaceTeams } from "./workspace-teams";
import { ProfileForm } from "./profile-form";
import { SecurityCenter } from "./security-center";
import { EventScheduleFields } from "./event-schedule";
import { CalendarEventDetail } from "./calendar-event-detail";
import { Notifications } from "./notifications";
import { EventReminders } from "./event-reminders";
import { DeadlineCalendar } from "./deadline-calendar";
import { TaskViews } from "./task-views";
import { ProjectTeam, FreshLogin } from "./project-team";
import { TaskHistory } from "./task-history";
import { TaskLinks } from "./task-links";
import { StorageLibrary } from "./storage-library";
import { NotePages, WorkspaceDocumentResults } from "./note-pages";
import { TaskNotes } from "./task-notes";
import { ActivityPanel } from "./activity";
import {
  ApiError,
  displayDay,
  localEventDay,
  scheduleLabel,
  isOpenTask,
  priorities,
  statusLabels,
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
  ["Note", NotebookPen],
  ["File", Files],
] as const;
type Page = (typeof pages)[number][0];
type Modal =
  | "notifications"
  | "eventDetail"
  | "event"
  | "team"
  | "notes"
  | "edit"
  | "task"
  | "project"
  | "search"
  | null;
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
    [searchType, setSearchType] = useState("all"),
    [searchLimit, setSearchLimit] = useState(30),
    [refresh, setRefresh] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [security, setSecurity] = useState<{ notice?: string } | null>(null);
  const expire = useCallback(() => {
    setProfileOpen(false);
    setSecurity(null);
    setAuth("login");
  }, []);
  const creationKey = useRef("");
  useEffect(() => {
    creationKey.current = crypto.randomUUID();
  }, [modal, workspace]);
  const [teamProjectId, setTeamProjectId] = useState("");
  const [needsFresh, setNeedsFresh] = useState(false);
  const [eventId, setEventId] = useState("");
  function openEvent(id: string) {
    setEventId(id);
    setError("");
    setModal("eventDetail");
  }
  const [requestedNote, setRequestedNote] = useState("");
  const [calendarDate, setCalendarDate] = useState("");
  const [editing, setEditing] = useState<Task | null>(null);
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!nav) return;
    const panel = sidebar.current,
      trigger = menuButton.current;
    if (!panel) return;
    panel.querySelector<HTMLButtonElement>(".drawer-close")?.focus();
    const wide = matchMedia("(min-width: 841px)");
    const closeIfWide = () => {
      if (wide.matches) setNav(false);
    };
    wide.addEventListener("change", closeIfWide);
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setNav(false);
        return;
      }
      if (event.key !== "Tab") return;
      const controls = panel?.querySelectorAll<HTMLElement>(
        "button:not(:disabled),select:not(:disabled)",
      );
      if (!controls?.length) return;
      const first = controls[0],
        last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", keyboard);
    return () => {
      wide.removeEventListener("change", closeIfWide);
      document.removeEventListener("keydown", keyboard);
      trigger?.focus();
    };
  }, [nav]);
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
    if (auth !== "ready") return;
    const refreshOnReturn = () => setRefresh((r) => r + 1);
    window.addEventListener("focus", refreshOnReturn);
    return () => window.removeEventListener("focus", refreshOnReturn);
  }, [auth]);
  useEffect(() => {
    if (
      data &&
      editing &&
      (modal === "edit" || modal === "notes") &&
      !data.tasks.some((t) => t.id === editing.id)
    ) {
      setModal(null);
      setEditing(null);
      setError("L’attività non è più presente tra le tue assegnazioni.");
    }
  }, [data, editing, modal]);
  useEffect(() => {
    if (!workspace) return;
    const abort = new AbortController();
    request<Overview>("workspaces/" + workspace + "/overview", {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) {
          setData(result);
          setPage((previous) =>
            previous === "Panoramica" ||
            (previous === "File"
              ? result.modules.storage
              : previous === "Note"
                ? result.modules.notes
                : previous === "Progetti"
                  ? result.modules.projects
                  : previous === "Agenda"
                    ? result.modules.tasks || result.modules.calendar
                    : result.modules.tasks)
              ? previous
              : "Panoramica",
          );
        }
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
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key === "k" &&
        data &&
        !nav &&
        !profileOpen &&
        !security &&
        !modal &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        setQuery("");
        setSearchType("all");
        setSearchLimit(30);
        setRequestedNote("");
        setModal("search");
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [data, security, modal, profileOpen, nav]);
  function navigate(next: Page, id = "") {
    setPage(next);
    setRequestedNote("");
    setProject(id);
    setNav(false);
    setModal(null);
    setQuery("");
    window.scrollTo(0, 0);
  }
  function switchWorkspace(id: string) {
    generation.current++;
    setWorkspace(id);
    setTeamProjectId("");
    setNeedsFresh(false);
    setCalendarDate("");
    setEditing(null);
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
        headers:
          method === "POST" ? { "Idempotency-Key": creationKey.current } : {},
        body: JSON.stringify(payload),
      });
      if (scope === generation.current) {
        setModal(null);
        if (
          route === "calendar/events" &&
          "event_day" in payload &&
          typeof payload.event_day === "string"
        )
          setCalendarDate(payload.event_day);
        else if (
          route === "calendar/events" &&
          "starts_at" in payload &&
          typeof payload.starts_at === "string"
        )
          setCalendarDate(
            localEventDay(payload.starts_at, profile?.timezone ?? "UTC"),
          );
        setRefresh((r) => r + 1);
      }
    } catch (e) {
      if (scope !== generation.current) return;
      if (e instanceof ApiError && e.status === 401) setAuth("login");
      else if (e instanceof ApiError && e.status === 428) setNeedsFresh(true);
      else if (e instanceof ApiError && e.status === 403) {
        setModal(null);
        setData(null);
        setError("I permessi del workspace sono cambiati.");
        setRefresh((n) => n + 1);
      } else if (e instanceof ApiError && e.status === 409) {
        setError(
          method === "POST"
            ? "La richiesta è già stata utilizzata con dati diversi. Riapri il modulo."
            : route.startsWith("calendar/")
              ? "L’evento o la risposta sono cambiati. Verifica i dati aggiornati e riprova."
              : "L’attività è cambiata. Riaprila per modificare la versione aggiornata.",
        );
        setRefresh((r) => r + 1);
      } else if (
        e instanceof ApiError &&
        e.status === 404 &&
        route.startsWith("calendar/")
      ) {
        setError("L’invito o il progetto non è più disponibile.");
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
  const done = projects.reduce((n, p) => n + p.completed, 0);
  const due = tasks.filter(isOpenTask),
    today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: profile?.timezone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
    weekEnd = new Date(today + "T12:00:00Z");
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
  const teamProject = byId.get(teamProjectId);
  const selected = byId.get(project),
    scoped = tasks.filter((t) => !project || t.project_id === project);
  const createProject =
    page === "Progetti" || !projects.length || !data?.modules.tasks;
  const canCreate =
    data && (createProject ? data.canCreateProject : data.modules.tasks);
  const searched = query.trim().toLocaleLowerCase("it");
  const searchTasks =
    searchType !== "all" && searchType !== "tasks"
      ? []
      : tasks.filter((t) => t.title.toLocaleLowerCase("it").includes(searched));
  const searchProjects =
    searchType !== "all" && searchType !== "projects"
      ? []
      : projects.filter((p) =>
          p.name.toLocaleLowerCase("it").includes(searched),
        );
  function openTask(task: Task, section: "edit" | "notes") {
    setNeedsFresh(false);
    setEditing(task);
    setError("");
    setModal(section);
  }
  function taskRow(t: Task) {
    return (
      <div className={"task-row " + (t.done ? "done" : "")} key={t.id}>
        <button
          className="check"
          disabled={busy}
          aria-label={(isOpenTask(t) ? "Completa " : "Riapri ") + t.title}
          onClick={() =>
            mutate(
              "tasks/" + t.id,
              { status: isOpenTask(t) ? "done" : "todo", version: t.version },
              "PATCH",
            )
          }
        >
          {t.done && <Check size={14} />}
        </button>
        <button
          className="row-body edit-task"
          disabled={busy}
          title="Modifica attività"
          onClick={() => openTask(t, "edit")}
        >
          <strong>{t.title}</strong>
          <small>
            {byId.get(t.project_id)?.name} <span>·</span> {displayDay(t.due)}
            {t.status !== "todo" && <> · {statusLabels[t.status]}</>}
          </small>
        </button>
        <button
          className="task-note-button"
          disabled={busy}
          title={"Note di " + t.title}
          aria-label={"Note di " + t.title}
          onClick={() => openTask(t, "notes")}
        >
          <NotebookPen size={16} />
          <span>Note</span>
        </button>
        <span className={"priority " + t.priority}>{t.priority}</span>
      </div>
    );
  }
  function teamButton(p: Project) {
    return (
      <button
        className="secondary"
        aria-label={(p.can_manage ? "Gestisci team di " : "Team di ") + p.name}
        onClick={() => {
          setTeamProjectId(p.id);
          setError("");
          setModal("team");
        }}
      >
        Team
      </button>
    );
  }
  function projectRow(p: Project) {
    const progress = p.total ? Math.round((p.completed / p.total) * 100) : 0;
    return (
      <button
        className="project-row"
        key={p.id}
        disabled={!data?.modules.tasks}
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
          setCalendarDate(t.due);
          navigate("Agenda");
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
          tabIndex={-1}
          aria-hidden="true"
          aria-label="Chiudi navigazione"
          onClick={() => setNav(false)}
        />
      )}
      <aside
        id="workspace-navigation"
        ref={sidebar}
        role={nav ? "dialog" : undefined}
        aria-modal={nav || undefined}
        aria-label={nav ? "Menu workspace" : undefined}
        className={nav ? "sidebar open" : "sidebar"}
      >
        <div className="brand">
          <b>
            <Layers3 strokeWidth={2.5} />
          </b>
          forma<span>.</span>
          {nav && (
            <button
              className="drawer-close icon-btn"
              aria-label="Chiudi menu"
              onClick={() => setNav(false)}
            >
              <X size={18} />
            </button>
          )}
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
          {pages
            .filter(
              ([title]) =>
                title === "Panoramica" ||
                (title === "File"
                  ? data?.modules.storage
                  : title === "Note"
                    ? data?.modules.notes
                    : title === "Progetti"
                      ? data?.modules.projects
                      : title === "Agenda"
                        ? data?.modules.tasks || data?.modules.calendar
                        : data?.modules.tasks),
            )
            .map(([title, Icon]) => (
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
              {data?.canCreateProject && (
                <button
                  aria-label="Crea progetto"
                  onClick={() => {
                    setNav(false);
                    setModal("project");
                  }}
                >
                  <Plus size={15} />
                </button>
              )}
            </div>
            <nav className="project-nav">
              {projects.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  disabled={!data?.modules.tasks}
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
          <button
            onClick={() => {
              setNav(false);
              setModal(null);
              setSecurity({});
            }}
          >
            <ShieldCheck size={17} />
            Centro sicurezza
          </button>
          <button onClick={theme}>
            {dark ? <Sun size={17} /> : <Moon size={17} />}Tema{" "}
            {dark ? "chiaro" : "scuro"}
          </button>
          <div className="profile">
            <span className="avatar">
              {profile?.name.slice(0, 2).toUpperCase()}
            </span>
            <button
              className="open-profile"
              title="Modifica profilo personale"
              onClick={() => {
                setNav(false);
                setProfileOpen(true);
              }}
            >
              <strong>{profile?.name}</strong>
              <small>Profilo personale</small>
            </button>
            <button aria-label="Esci" title="Esci" onClick={logout}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <div className="surface" inert={nav}>
        <header className="topbar">
          <button
            className="menu-icon"
            ref={menuButton}
            aria-controls="workspace-navigation"
            aria-expanded={nav}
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
            className="icon-btn"
            aria-label="Notifiche"
            onClick={() => {
              setModal("notifications");
            }}
          >
            <Bell size={18} />
          </button>
          <button
            aria-label="Cerca nel workspace ⌘ K"
            className="search-trigger"
            disabled={!data}
            onClick={() => {
              setQuery("");
              setSearchType("all");
              setSearchLimit(30);
              setRequestedNote("");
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
                  timeZone: profile?.timezone ?? "UTC",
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
                    ? "Scadenze personali e inviti agli eventi di progetto."
                    : page === "File"
                      ? "Cartelle personali, di progetto e del workspace."
                      : page === "Note"
                        ? "Le tue pagine e quelle condivise con te nel workspace."
                        : page === "Progetti"
                          ? "Avanzamento delle tue attività per progetto."
                          : selected
                            ? "Le tue attività in questo progetto."
                            : "Gestisci le attività assegnate a te."}
              </p>
            </div>
            <div className="heading-actions">
              {page === "Le mie attività" && selected && teamButton(selected)}
              {page === "Agenda" &&
                data?.modules.calendar &&
                projects.some((p) => p.can_manage) && (
                  <button
                    className="secondary"
                    onClick={() => {
                      setError("");
                      setModal("event");
                    }}
                  >
                    <CalendarDays size={17} />
                    Nuovo evento
                  </button>
                )}
              {page !== "File" && page !== "Note" && canCreate && (
                <button
                  className="primary"
                  onClick={() => setModal(createProject ? "project" : "task")}
                >
                  <Plus size={17} />
                  {createProject ? "Nuovo progetto" : "Nuova attività"}
                </button>
              )}
            </div>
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
              {!data.modules.projects && (
                <p>Nessun modulo operativo attivo in questo workspace.</p>
              )}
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
                      due.length,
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
                        (t) =>
                          t.due >= today &&
                          t.due <= weekEnd.toISOString().slice(0, 10),
                      ).length,
                      "Nei prossimi 7 giorni",
                      "amber",
                    ],
                  ] as const
                )
                  .filter(([Icon]) =>
                    Icon === FolderKanban
                      ? data.modules.projects
                      : data.modules.tasks,
                  )
                  .map(([Icon, label, value, detail, color]) => (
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
              {data.modules.calendar &&
                data.modules.projects &&
                profile?.event_reminders && (
                  <EventReminders
                    key={workspace}
                    workspace={workspace}
                    refresh={refresh}
                    zone={profile?.timezone ?? "UTC"}
                    expire={expire}
                    open={(id, day) => {
                      setCalendarDate(day);
                      navigate("Agenda");
                      openEvent(id);
                    }}
                  />
                )}
              {data.calendarUpdates.length > 0 && (
                <section
                  className="card assignment-notices"
                  aria-label="Aggiornamenti eventi"
                >
                  <header className="card-header">
                    <h2>Aggiornamenti eventi</h2>
                  </header>
                  <div className="list">
                    {data.calendarUpdates.map((event) => (
                      <div className="event-notice" key={event.id}>
                        <button
                          className="agenda-row"
                          onClick={() => {
                            setCalendarDate(event.event_day);
                            navigate("Agenda");
                            openEvent(event.id);
                          }}
                        >
                          <CalendarDays size={18} />
                          <span className="row-body">
                            <strong>{event.title}</strong>
                            <small>
                              {event.cancelled
                                ? "Evento annullato"
                                : "Evento aggiornato"}{" "}
                              ·{" "}
                              {scheduleLabel(
                                event,
                                profile?.timezone ?? "UTC",
                              ) || displayDay(event.event_day)}
                            </small>
                          </span>
                        </button>
                        <button
                          className="secondary"
                          aria-label={"Segna come letto: " + event.title}
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              "calendar/events/" + event.id + "/read",
                              { version: event.event_version },
                              "PUT",
                            )
                          }
                        >
                          Segna come letto
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {data.invitations.length > 0 && (
                <section
                  className="card assignment-notices"
                  aria-label="Inviti da confermare"
                >
                  <header className="card-header">
                    <h2>Inviti da confermare</h2>
                  </header>
                  <div className="list">
                    {data.invitations.map((event) => (
                      <button
                        key={event.id}
                        className="agenda-row"
                        onClick={() => {
                          setCalendarDate(event.event_day);
                          navigate("Agenda");
                        }}
                      >
                        <CalendarDays size={18} />
                        <span className="row-body">
                          <strong>{event.title}</strong>
                          <small>
                            {byId.get(event.project_id)?.name} ·{" "}
                            {scheduleLabel(event, profile?.timezone ?? "UTC") ||
                              displayDay(event.event_day)}
                          </small>
                        </span>
                        <ChevronRight size={15} />
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {data.assignments.length > 0 && (
                <section className="card assignment-notices">
                  <header className="card-header">
                    <h2>Assegnazioni ricevute</h2>
                  </header>
                  <div className="list">
                    {data.assignments.map((n) => {
                      const task = tasks.find((t) => t.id === n.id);
                      return (
                        task && (
                          <button
                            key={n.id}
                            className="text-btn"
                            onClick={() => openTask(task, "edit")}
                          >
                            {n.title}
                          </button>
                        )
                      );
                    })}
                  </div>
                </section>
              )}
              <div className="grid">
                {data.modules.tasks && (
                  <>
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
                  </>
                )}
                {data.modules.projects && (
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
                          {data.canCreateProject
                            ? "Crea il primo progetto del workspace."
                            : "Nessun progetto nel workspace."}
                        </p>
                      )}
                    </div>
                  </section>
                )}
                {data.modules.tasks && (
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
                        <p className="empty">Nessuna attività aperta.</p>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </>
          )}
          {data?.modules.storage && page === "File" && (
            <StorageLibrary
              workspace={workspace}
              key={workspace}
              refresh={refresh}
              expire={expire}
            />
          )}
          {data?.modules.notes && page === "Note" && (
            <NotePages
              requested={requestedNote}
              key={workspace}
              workspace={workspace}
              refresh={refresh}
              expire={expire}
            />
          )}
          {data && page === "Progetti" && (
            <section className="card list">
              {projects.map((p) => (
                <div className="project-team-row" key={p.id}>
                  {projectRow(p)}
                  {teamButton(p)}
                </div>
              ))}
              {!projects.length && (
                <p className="empty">Nessun progetto presente.</p>
              )}
            </section>
          )}
          {data && page === "Agenda" && (
            <DeadlineCalendar
              zone={profile?.timezone ?? "UTC"}
              key={workspace}
              workspace={workspace}
              calendarEnabled={data.modules.calendar}
              refresh={refresh}
              expire={expire}
              busy={busy}
              openEvent={openEvent}
              respond={(event, response) =>
                void mutate(
                  "calendar/events/" + event.id + "/rsvp",
                  { version: event.version, response },
                  "PUT",
                )
              }
              selected={calendarDate || today}
              today={today}
              select={setCalendarDate}
              tasks={due}
              projects={byId}
              renderTask={taskRow}
            />
          )}
          {data && page === "Le mie attività" && (
            <TaskViews
              key={workspace}
              project={project}
              selectProject={(id) => navigate("Le mie attività", id)}
              tasks={scoped}
              projects={byId}
              busy={busy}
              filter={filter}
              setFilter={setFilter}
              renderTask={taskRow}
              openTask={openTask}
              changeStatus={(task, status) =>
                mutate(
                  "tasks/" + task.id,
                  { status, version: task.version },
                  "PATCH",
                )
              }
            />
          )}
        </main>
      </div>
      {profileOpen && profile && (
        <Overlay title="Profilo personale" close={() => setProfileOpen(false)}>
          <ProfileForm
            profile={profile}
            onExpired={expire}
            onSave={(changes) => {
              setProfile({ ...profile, ...changes });
              firstVisit = Promise.resolve({ ...profile, ...changes });
              setProfileOpen(false);
              setRefresh((n) => n + 1);
            }}
          />
          {workspace && (
            <WorkspaceTeams
              key={workspace}
              workspace={workspace}
              name={
                profile.workspaces.find((w) => w.id === workspace)?.name ??
                "workspace"
              }
            />
          )}
        </Overlay>
      )}
      {security && (
        <Overlay title="Centro sicurezza" close={() => setSecurity(null)}>
          <SecurityCenter
            onExpired={expire}
            timezone={profile?.timezone ?? "UTC"}
            notice={security.notice}
          />
        </Overlay>
      )}
      {modal === "notifications" && (
        <Overlay title="Notifiche" close={() => setModal(null)}>
          <Notifications
            key={workspace}
            workspace={
              data?.modules.calendar || data?.modules.tasks ? workspace : ""
            }
            zone={profile?.timezone ?? "UTC"}
            refresh={refresh}
            expire={expire}
            changed={() => setRefresh((n) => n + 1)}
            open={async (n, signal) => {
              if (n.source === "security") {
                setModal(null);
                setSecurity({ notice: n.id });
                return;
              }
              if (n.source === "calendar") {
                setCalendarDate(n.event_day);
                navigate("Agenda");
                openEvent(n.resource_id);
                return;
              }
              const current = await request<Overview>(
                "workspaces/" + workspace + "/overview",
                { signal },
              );
              if (signal.aborted) return;
              const task = current.tasks.find(
                (entry) => entry.id === n.resource_id,
              );
              if (!task) throw new ApiError(404);
              setData(current);
              openTask(task, "edit");
            }}
          />
        </Overlay>
      )}
      {modal && modal !== "notifications" && data && (
        <Overlay
          title={
            modal === "eventDetail"
              ? "Dettagli evento"
              : modal === "event"
                ? "Nuovo evento di progetto"
                : modal === "team"
                  ? teamProject
                    ? "Team · " + teamProject.name
                    : "Team"
                  : modal === "notes"
                    ? "Note attività"
                    : modal === "edit"
                      ? "Modifica attività"
                      : modal === "task"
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
          {needsFresh && modal === "edit" && (
            <FreshLogin confirmed={() => setNeedsFresh(false)} />
          )}
          {modal === "eventDetail" && data.modules.calendar ? (
            <CalendarEventDetail
              zone={profile?.timezone ?? "UTC"}
              refresh={refresh}
              key={workspace + eventId}
              path={"workspaces/" + workspace + "/calendar/events/" + eventId}
              projects={byId}
              expire={expire}
              saved={(day) => {
                setCalendarDate(day);
                setModal(null);
                setRefresh((n) => n + 1);
              }}
            />
          ) : modal === "eventDetail" ? (
            <p>Il calendario non è disponibile.</p>
          ) : modal === "event" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void mutate(
                  "calendar/events",
                  Object.fromEntries(new FormData(e.currentTarget)),
                );
              }}
            >
              <label>
                Titolo evento
                <input name="title" required maxLength={160} autoFocus />
              </label>
              <label>
                Progetto
                <select name="project_id" required>
                  {projects
                    .filter((p) => p.can_manage)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <EventScheduleFields
                day={calendarDate || today}
                zone={profile?.timezone ?? "UTC"}
              />
              <label>
                Descrizione
                <textarea name="description" rows={3} maxLength={2000} />
              </label>
              <p>
                I membri attuali del team riceveranno un invito nella loro
                Agenda.
              </p>
              <footer>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setModal(null)}
                >
                  Annulla
                </button>
                <button className="primary" disabled={busy}>
                  Crea e invita il team
                </button>
              </footer>
            </form>
          ) : modal === "team" ? (
            teamProject?.can_manage ? (
              <ProjectTeam
                key={workspace + teamProject.id}
                path={"workspaces/" + workspace + "/projects/" + teamProject.id}
                expire={expire}
                changed={() => setRefresh((r) => r + 1)}
              />
            ) : (
              <p>
                {!teamProject
                  ? "Il progetto non è più disponibile in questo workspace."
                  : !teamProject.has_lead
                    ? "Per gestire questo team occorre prima assegnare un responsabile al progetto."
                    : "La gestione del team è riservata al responsabile del progetto e ai suoi delegati."}
              </p>
            )
          ) : modal === "notes" && editing ? (
            <TaskNotes
              key={workspace + editing.id}
              path={
                "workspaces/" + workspace + "/tasks/" + editing.id + "/notes"
              }
              title={editing.title}
              expire={expire}
            />
          ) : modal === "search" ? (
            <>
              <label className="search-field">
                <Search size={18} />
                <input
                  aria-label="Cerca nel workspace"
                  maxLength={160}
                  autoFocus
                  placeholder="Cerca nel workspace…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSearchLimit(30);
                  }}
                />
              </label>
              <label>
                Tipo di risultato
                <select
                  value={searchType}
                  onChange={(e) => {
                    setSearchType(e.target.value);
                    setSearchLimit(30);
                  }}
                >
                  <option value="all">Tutti</option>
                  {data.modules.notes && <option value="notes">Pagine</option>}
                  {data.modules.storage && <option value="files">File</option>}
                  {data.modules.projects && (
                    <option value="projects">Progetti</option>
                  )}
                  {data.modules.tasks && (
                    <option value="tasks">Attività</option>
                  )}
                </select>
              </label>
              <div className="results">
                {searchProjects.map(projectRow)}
                {searchTasks.slice(0, searchLimit).map(taskRow)}
                {searchTasks.length > searchLimit && (
                  <button
                    className="secondary"
                    onClick={() => setSearchLimit((n) => n + 30)}
                  >
                    Mostra altre attività
                  </button>
                )}
                {(data.modules.notes &&
                  ["all", "notes"].includes(searchType)) ||
                (data.modules.storage &&
                  ["all", "files"].includes(searchType)) ? (
                  <WorkspaceDocumentResults
                    notes={
                      data.modules.notes &&
                      ["all", "notes"].includes(searchType)
                    }
                    files={
                      data.modules.storage &&
                      ["all", "files"].includes(searchType)
                    }
                    workspace={workspace}
                    query={query}
                    otherwiseEmpty={
                      !searchProjects.length && !searchTasks.length
                    }
                    expire={expire}
                    open={(id) => {
                      navigate("Note");
                      setRequestedNote(id);
                    }}
                  />
                ) : (
                  !searchProjects.length &&
                  !searchTasks.length && <p>Nessun risultato.</p>
                )}
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                if (modal === "edit" && editing)
                  void mutate(
                    "tasks/" + editing.id + "/details",
                    {
                      ...fields,
                      project_id: fields.project_id ?? editing.project_id,
                      version: editing.version,
                    },
                    "PUT",
                  );
                else
                  void mutate(
                    modal === "project" ? "projects" : "tasks",
                    fields,
                  );
              }}
            >
              <label>
                {modal === "project" ? "Nome progetto" : "Titolo attività"}
                <input
                  name={modal === "project" ? "name" : "title"}
                  defaultValue={modal === "edit" ? editing?.title : ""}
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
                      disabled={modal === "edit" && editing?.shared}
                      defaultValue={
                        (modal === "edit" && editing?.project_id) ||
                        project ||
                        projects[0]?.id
                      }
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
                        defaultValue={
                          (modal === "edit" && editing?.due) ||
                          (page === "Agenda" && calendarDate) ||
                          today
                        }
                        required
                      />
                    </label>
                    <label>
                      Priorità
                      <select
                        name="priority"
                        defaultValue={
                          (modal === "edit" && editing?.priority) || "Media"
                        }
                      >
                        {priorities.map((priority) => (
                          <option key={priority}>{priority}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </>
              )}
              {modal === "edit" &&
                editing &&
                !editing.shared &&
                byId.get(editing.project_id)?.joined && (
                  <div className="task-sharing">
                    <p>
                      Condividi questa attività con i gestori del progetto per
                      consentirne la riassegnazione. Gli appunti restano
                      personali.
                    </p>
                    <button
                      className="secondary"
                      type="button"
                      disabled={busy || needsFresh}
                      onClick={() =>
                        mutate(
                          "tasks/" + editing.id + "/share",
                          { version: editing.version },
                          "PUT",
                        )
                      }
                    >
                      Condividi attività
                    </button>
                  </div>
                )}
              {modal === "edit" && editing && (
                <TaskHistory
                  shared={editing.shared}
                  key={workspace + editing.id}
                  path={
                    "workspaces/" +
                    workspace +
                    "/tasks/" +
                    editing.id +
                    "/history"
                  }
                  timezone={profile?.timezone ?? "UTC"}
                  expire={expire}
                />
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
                      : modal === "edit"
                        ? "Salva modifiche"
                        : "Crea attività"}
                </button>
              </footer>
            </form>
          )}
          {modal === "edit" && editing && (
            <TaskLinks
              key={workspace + editing.id}
              workspace={workspace}
              task={editing.id}
              modules={data.modules}
              project={byId.get(editing.project_id)}
              expire={expire}
              openProject={(id) => navigate("Le mie attività", id)}
              openNote={(id) => {
                navigate("Note");
                setRequestedNote(id);
              }}
              openEvent={openEvent}
            />
          )}
        </Overlay>
      )}
    </div>
  );
}
