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
  Receipt,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
  X,
} from "lucide-react";
import { WorkspaceTeams } from "./workspace-teams";
import {
  WorkspaceAdministration,
  type AdministrationEntry,
} from "./workspace-administration";
import { ProfileAvatar, ProfileForm } from "./profile-form";
import { SecurityCenter, securityReturn } from "./security-center";
import { CalendarCreateForm } from "./calendar-create-form";
import { CalendarEventDetail } from "./calendar-event-detail";
import { Notifications } from "./notifications";
import { EventReminders } from "./event-reminders";
import { DeadlineCalendar } from "./deadline-calendar";
import { TaskViews } from "./task-views";
import { ProjectTeam, FreshLogin } from "./project-team";
import { TaskHistory } from "./task-history";
import { TaskLinks } from "./task-links";
import { TaskDetailsFields } from "./task-details-fields";
import { TaskConversation } from "./task-conversation";
import { ProjectDetails, ProjectForm } from "./project-details";
import { StorageLibrary } from "./storage-library";
import { Expenses } from "./expenses";
import { NotePages } from "./note-pages";
import { WorkspaceSearch } from "./workspace-search";
import { TaskNotes } from "./task-notes";
import { ActivityPanel } from "./activity";
import { DashboardMetrics } from "./dashboard-metrics";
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
  type TaskDetails,
  type TaskFilter,
  type ChecklistItem,
} from "./model";

const pages = [
  ["Panoramica", LayoutDashboard],
  ["Progetti", FolderKanban],
  ["Le mie attività", ListChecks],
  ["Agenda", CalendarDays],
  ["Note", NotebookPen],
  ["File", Files],
  ["Spese", Receipt],
] as const;
type Page = (typeof pages)[number][0];
type Modal =
  | "notifications"
  | "memberDirectory"
  | "eventDetail"
  | "event"
  | "team"
  | "taskDiscussion"
  | "notes"
  | "edit"
  | "task"
  | "project"
  | "projectDetails"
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
  titleLanguage,
  wide = false,
  close,
  children,
}: {
  title: string;
  titleLanguage?: Profile["language"];
  /** Wider panel for tables, editors and multi-section content. */
  wide?: boolean;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    // showModal() focuses the first control; React's autoFocus ran earlier
    // while the dialog was closed, so restore it for marked fields.
    d?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => d?.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      className={wide ? "dialog-wide" : undefined}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2 lang={titleLanguage}>{title}</h2>
          <button
            className="icon-btn"
            onClick={close}
            lang={titleLanguage}
            aria-label={titleLanguage === "en" ? "Close" : "Chiudi"}
          >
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
  const [canRecoverAccount, setCanRecoverAccount] = useState(false);
  useEffect(() => {
    if (auth !== "login") return;
    const controller = new AbortController();
    void request<{ canRecoverAccount: boolean }>("auth/mode", {
      signal: controller.signal,
    }).then(
      (mode) => {
        if (!controller.signal.aborted)
          setCanRecoverAccount(mode.canRecoverAccount);
      },
      () => {},
    );
    return () => controller.abort();
  }, [auth]);
  const [workspace, setWorkspace] = useState(""),
    [page, setPage] = useState<Page>("Panoramica"),
    [data, setData] = useState<Overview | null>(null);
  const [modal, setModal] = useState<Modal>(null),
    [nav, setNav] = useState(false),
    // null until the stored preference is read, so the first effect run
    // does not overwrite the theme applied before paint by layout.tsx.
    [dark, setDark] = useState<boolean | null>(null),
    [project, setProject] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState<TaskFilter>("Aperte"),
    [refresh, setRefresh] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [administrationEntry, setAdministrationEntry] =
    useState<AdministrationEntry>({ section: "members" });
  const [showStorageUsage, setShowStorageUsage] = useState(false);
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
  const [detailsProjectId, setDetailsProjectId] = useState("");
  const [discussion, setDiscussion] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [needsFresh, setNeedsFresh] = useState(false);
  const [eventId, setEventId] = useState("");
  function openAdministration(entry: AdministrationEntry) {
    setAdministrationEntry(entry);
    setNav(false);
    setModal("memberDirectory");
  }
  function openEvent(id: string) {
    setEventId(id);
    setError("");
    setModal("eventDetail");
  }
  const [requestedNote, setRequestedNote] = useState("");
  const [calendarDate, setCalendarDate] = useState("");
  const [editing, setEditing] = useState<Task | null>(null);
  const [taskDetails, setTaskDetails] = useState<TaskDetails | "failed" | null>(
    null,
  );
  const [detailAttempt, setDetailAttempt] = useState(0);
  const editingId = editing?.id;
  useEffect(() => {
    if (modal !== "edit" || !editingId) return;
    const abort = new AbortController();
    request<TaskDetails>(
      "workspaces/" + workspace + "/tasks/" + editingId + "/details",
      {
        signal: abort.signal,
      },
    ).then(
      (details) => {
        if (!abort.signal.aborted) setTaskDetails(details);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setTaskDetails("failed");
      },
    );
    return () => abort.abort();
  }, [modal, workspace, editingId, detailAttempt, expire]);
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
        if (sessionStorage.getItem(securityReturn)) {
          sessionStorage.removeItem(securityReturn);
          setSecurity({});
        }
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
    if (dark === null) return;
    const root = document.documentElement;
    // Swap every color at once: hover transitions must not blend themes.
    root.dataset.themeSwitching = "";
    root.dataset.theme = dark ? "dark" : "light";
    void document.body.offsetHeight;
    delete root.dataset.themeSwitching;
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
                : previous === "Spese"
                  ? result.modules.finance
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
        setRequestedNote("");
        setModal("search");
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [data, security, modal, profileOpen, nav]);
  function navigate(next: Page, id = "") {
    setPage(next);
    setShowStorageUsage(false);
    setRequestedNote("");
    setProject(id);
    setNav(false);
    setModal(null);
    window.scrollTo(0, 0);
  }
  function switchWorkspace(id: string) {
    generation.current++;
    setWorkspace(id);
    setTeamProjectId("");
    setNeedsFresh(false);
    setCalendarDate("");
    setFilter("Aperte");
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
          route === "projects"
            ? "Il codice è già in uso o la richiesta è stata già registrata. Verifica i dati oppure riapri il modulo."
            : method === "POST"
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
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const result = await request<
        { providerLogoutUrl: string | null } | undefined
      >("auth/logout", {
        method: "POST",
        body: JSON.stringify({ provider: true }),
      });
      sessionStorage.setItem("signed-out", "1");
      firstVisit = undefined;
      location.assign(
        result
          ? (result.providerLogoutUrl ?? "/?logout=provider-unavailable")
          : "/",
      );
    } catch {
      setError("Disconnessione non riuscita. Riprova.");
      setLoggingOut(false);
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
            {new URLSearchParams(location.search).get("logout") ===
              "provider-unavailable" && (
              <p role="status">
                La sessione Forma è terminata. La disconnessione dal servizio di
                accesso non è disponibile.
              </p>
            )}
            <button className="primary" onClick={login}>
              Accedi <ArrowRight size={16} />
            </button>
            {canRecoverAccount && (
              <a href="/api/v1/auth/recovery">Hai dimenticato la password?</a>
            )}
          </>
        ) : (
          <>
            <p role="alert">Servizio temporaneamente non disponibile.</p>
            <button className="secondary" onClick={() => location.reload()}>
              Riprova
            </button>
          </>
        )}
      </main>
    );
  const projects = data?.projects || [],
    tasks = data?.tasks || [],
    byId = new Map(projects.map((p) => [p.id, p]));
  const active = profile?.workspaces.find((w) => w.id === workspace);
  const profileLanguage = profile?.language ?? "it";
  const profileTitle =
    profileLanguage === "en" ? "Personal profile" : "Profilo personale";
  const showContentModal =
    modal && modal !== "notifications" && modal !== "memberDirectory";
  const due = tasks.filter(isOpenTask),
    today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: profile?.timezone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  const teamProject = byId.get(teamProjectId);
  const selected = byId.get(project),
    scoped = tasks.filter((t) => !project || t.project_id === project);
  const createProject =
    page === "Progetti" || !projects.length || !data?.modules.tasks;
  const canCreate =
    data && (createProject ? data.canCreateProject : data.modules.tasks);
  function openTask(task: Task, section: "edit" | "notes") {
    setNeedsFresh(false);
    setTaskDetails(null);
    setEditing(task);
    setError("");
    setModal(section);
  }
  const editDetails =
    modal === "edit" && taskDetails !== "failed" ? taskDetails : null;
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
  function projectDetailsButton(p: Project) {
    return (
      <button
        className="secondary"
        aria-label={"Scheda di " + p.name}
        onClick={() => {
          setDetailsProjectId(p.id);
          setError("");
          setModal("projectDetails");
        }}
      >
        Scheda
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
      <a className="skip-link" href="#main-content">
        Vai al contenuto
      </a>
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
                    : title === "Spese"
                      ? data?.modules.finance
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
            <div className="nav-label">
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
          {(data?.canReadMemberDirectory ||
            data?.canReadMembershipAudit ||
            data?.canReadWorkspaceSettingsAudit ||
            data?.canManageInvitations ||
            data?.canManageCalendarPublishers ||
            data?.canManageWorkspaceModules ||
            data?.canManageWorkspaceTimezone) && (
            <button onClick={() => openAdministration({ section: "members" })}>
              <Users size={17} />
              Amministrazione workspace
            </button>
          )}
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
            <ProfileAvatar
              name={profile?.name ?? ""}
              color={profile?.avatar_color ?? "violet"}
            />
            <button
              className="open-profile"
              title={
                profileLanguage === "en"
                  ? "Edit personal profile"
                  : "Modifica profilo personale"
              }
              onClick={() => {
                setNav(false);
                setProfileOpen(true);
              }}
            >
              <strong>{profile?.name}</strong>
              <small lang={profileLanguage}>{profileTitle}</small>
            </button>
            <button
              aria-label="Esci"
              title="Esci"
              onClick={logout}
              disabled={loggingOut}
            >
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
            aria-label="Cerca nel workspace ⌘ K"
            className="search-trigger"
            disabled={!data}
            onClick={() => {
              setRequestedNote("");
              setModal("search");
            }}
          >
            <Search size={16} />
            <span>Cerca nel workspace</span>
            <kbd>⌘ K</kbd>
          </button>
          <button
            className="icon-btn"
            aria-label="Notifiche"
            onClick={() => {
              setModal("notifications");
            }}
          >
            <Bell size={18} />
          </button>
        </header>
        <main className="content" id="main-content" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <div className="dayline" lang={profileLanguage}>
                {new Date().toLocaleDateString(
                  profileLanguage === "en" ? "en-GB" : "it-IT",
                  {
                    timeZone: profile?.timezone ?? "UTC",
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  },
                )}
              </div>
              <h1>
                {selected && page === "Le mie attività" ? selected.name : page}
              </h1>
              <p>
                {page === "Panoramica"
                  ? "Progetti, attività e scadenze del tuo workspace."
                  : page === "Agenda"
                    ? "Scadenze personali, eventi di progetto ed eventi aziendali."
                    : page === "File"
                      ? "Cartelle personali, di progetto e del workspace."
                      : page === "Note"
                        ? "Le tue pagine e quelle condivise con te nel workspace."
                        : page === "Spese"
                          ? "Gestisci le tue bozze di spesa in questo workspace."
                          : page === "Progetti"
                            ? "Avanzamento delle tue attività per progetto."
                            : selected
                              ? "Le tue attività in questo progetto."
                              : "Gestisci le attività assegnate a te."}
              </p>
            </div>
            <div className="heading-actions">
              {page === "Le mie attività" && selected && (
                <>
                  {projectDetailsButton(selected)}
                  {teamButton(selected)}
                </>
              )}
              {page === "Agenda" &&
                data?.modules.calendar &&
                (data.canPublishWorkspaceEvent ||
                  projects.some((p) => p.can_manage)) && (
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
              {page !== "File" &&
                page !== "Note" &&
                page !== "Spese" &&
                canCreate && (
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
              {data.metrics && (
                <DashboardMetrics
                  metrics={data.metrics}
                  timezone={profile?.timezone ?? "UTC"}
                  openAdministration={openAdministration}
                  openProjects={() => navigate("Progetti")}
                  openTasks={(value) => {
                    navigate("Le mie attività");
                    setFilter(value);
                  }}
                  openStorage={() => {
                    navigate("File");
                    setShowStorageUsage(true);
                  }}
                />
              )}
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
                            {event.project_id
                              ? byId.get(event.project_id)?.name
                              : "Aziendale"}{" "}
                            ·{" "}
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
              openUsage={showStorageUsage}
              quotaChanged={() => setRefresh((r) => r + 1)}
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
          {data?.modules.finance && page === "Spese" && (
            <Expenses
              key={workspace}
              workspace={workspace}
              today={today}
              expire={expire}
            />
          )}
          {data && page === "Progetti" && (
            <section className="card list">
              {projects.map((p) => (
                <div className="project-team-row" key={p.id}>
                  {projectRow(p)}
                  <div className="project-team-actions">
                    {projectDetailsButton(p)}
                    {teamButton(p)}
                  </div>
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
              deadlineRange={data.metrics?.tasks ?? null}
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
        <Overlay
          title={profileTitle}
          titleLanguage={profileLanguage}
          close={() => setProfileOpen(false)}
        >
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
        <Overlay title="Centro sicurezza" wide close={() => setSecurity(null)}>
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
      {modal === "memberDirectory" && workspace && (
        <Overlay
          title="Amministrazione workspace"
          wide
          close={() => {
            setModal(null);
            setRefresh((r) => r + 1);
          }}
        >
          <WorkspaceAdministration
            key={workspace}
            workspace={workspace}
            name={active?.name ?? "questo workspace"}
            timezone={profile?.timezone ?? "UTC"}
            canReadMembers={Boolean(data?.canReadMemberDirectory)}
            canReadAudit={Boolean(data?.canReadMembershipAudit)}
            canReadSettingsAudit={Boolean(data?.canReadWorkspaceSettingsAudit)}
            canManageInvitations={Boolean(data?.canManageInvitations)}
            canManageCalendarPublishers={Boolean(
              data?.canManageCalendarPublishers,
            )}
            canManageWorkspaceModules={Boolean(data?.canManageWorkspaceModules)}
            canManageWorkspaceTimezone={Boolean(
              data?.canManageWorkspaceTimezone,
            )}
            modulesChanged={() => setRefresh((r) => r + 1)}
            initialEntry={administrationEntry}
            expire={expire}
          />
        </Overlay>
      )}
      {showContentModal && data && (
        <Overlay
          title={
            modal === "eventDetail"
              ? "Dettagli evento"
              : modal === "event"
                ? "Nuovo evento"
                : modal === "team"
                  ? teamProject
                    ? "Team · " + teamProject.name
                    : "Team"
                  : modal === "taskDiscussion"
                    ? (discussion?.title ?? "Attività")
                    : modal === "notes"
                      ? "Note attività"
                      : modal === "edit"
                        ? "Modifica attività"
                        : modal === "task"
                          ? "Nuova attività"
                          : modal === "projectDetails"
                            ? "Scheda progetto"
                            : modal === "project"
                              ? "Nuovo progetto"
                              : "Cerca nel workspace"
          }
          wide={
            modal === "edit" ||
            modal === "projectDetails" ||
            modal === "team" ||
            modal === "taskDiscussion"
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
            <CalendarCreateForm
              key={workspace}
              workspace={workspace}
              projects={projects.filter((entry) => entry.can_manage)}
              canPublishWorkspace={data.canPublishWorkspaceEvent}
              day={calendarDate || today}
              zone={profile?.timezone ?? "UTC"}
              workspaceZone={data.workspaceTimezone ?? "UTC"}
              busy={busy}
              expire={expire}
              create={(fields) => void mutate("calendar/events", fields)}
              close={() => setModal(null)}
            />
          ) : modal === "team" ? (
            teamProject?.can_manage ? (
              <ProjectTeam
                key={workspace + teamProject.id}
                path={"workspaces/" + workspace + "/projects/" + teamProject.id}
                expire={expire}
                changed={() => setRefresh((r) => r + 1)}
                openDiscussion={(task) => {
                  setDiscussion(task);
                  setError("");
                  setModal("taskDiscussion");
                }}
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
          ) : modal === "taskDiscussion" ? (
            discussion && (
              <TaskConversation
                key={workspace + discussion.id}
                path={"workspaces/" + workspace + "/tasks/" + discussion.id}
                timezone={profile?.timezone ?? "UTC"}
                expire={expire}
                refresh={refresh}
                storage={data.modules.storage}
                canUpload={false}
                expanded
              />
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
            <WorkspaceSearch
              key={workspace}
              workspace={workspace}
              modules={data.modules}
              refresh={refresh}
              expire={expire}
              openProject={(id) => {
                setDetailsProjectId(id);
                setError("");
                setModal("projectDetails");
              }}
              openNote={(id) => {
                navigate("Note");
                setRequestedNote(id);
              }}
              renderTask={(task) =>
                task.editable ? (
                  taskRow(task)
                ) : (
                  <button
                    type="button"
                    className="agenda-row"
                    key={task.id}
                    onClick={() => {
                      setDiscussion(task);
                      setError("");
                      setModal("taskDiscussion");
                    }}
                  >
                    <span className="row-body">
                      <strong>{task.title}</strong>
                      <small>
                        {byId.get(task.project_id)?.name} ·{" "}
                        {displayDay(task.due)}
                      </small>
                    </span>
                  </button>
                )
              }
            />
          ) : modal === "project" ? (
            <ProjectForm
              busy={busy}
              onSave={(draft) => void mutate("projects", draft)}
              onCancel={() => setModal(null)}
            />
          ) : modal === "projectDetails" ? (
            <ProjectDetails
              key={workspace + detailsProjectId}
              path={
                "workspaces/" +
                workspace +
                "/projects/" +
                detailsProjectId +
                "/details"
              }
              expire={expire}
              changed={() => setRefresh((r) => r + 1)}
              timezone={profile?.timezone ?? "UTC"}
              openResource={(resource) => {
                if (resource.kind === "note") {
                  navigate("Note");
                  setRequestedNote(resource.id);
                } else if (resource.kind === "event") {
                  setCalendarDate(resource.day);
                  navigate("Agenda");
                  openEvent(resource.id);
                } else if (resource.kind === "task") {
                  const task = tasks.find((item) => item.id === resource.id);
                  if (task && resource.editable) openTask(task, "edit");
                  else {
                    setDiscussion(resource);
                    setError("");
                    setModal("taskDiscussion");
                  }
                }
              }}
            />
          ) : modal === "edit" && !editDetails ? (
            taskDetails === "failed" ? (
              <p role="alert">
                Impossibile caricare l’attività.{" "}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setTaskDetails(null);
                    setDetailAttempt((n) => n + 1);
                  }}
                >
                  Riprova
                </button>
              </p>
            ) : (
              <p role="status">Caricamento attività…</p>
            )
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                const startsOn = String(fields.starts_on);
                if (startsOn && startsOn > String(fields.due)) {
                  setError("La data d’inizio deve essere entro la scadenza.");
                  return;
                }
                const tags = String(fields.tags)
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean);
                if (
                  tags.length > 12 ||
                  tags.some((tag) => tag.length > 32) ||
                  new Set(tags.map((tag) => tag.toLowerCase())).size !==
                    tags.length
                ) {
                  setError(
                    "Usa fino a 12 tag distinti, con al massimo 32 caratteri ciascuno.",
                  );
                  return;
                }
                const checklist = JSON.parse(
                  String(fields.checklist),
                ) as ChecklistItem[];
                if (checklist.some((item) => !item.text.trim())) {
                  setError("Inserisci un testo per ogni voce della checklist.");
                  return;
                }
                const task = {
                  ...fields,
                  starts_on: startsOn || null,
                  tags,
                  checklist,
                };
                if (editDetails)
                  void mutate(
                    "tasks/" + editDetails.id + "/details",
                    {
                      ...task,
                      project_id: fields.project_id ?? editDetails.project_id,
                      version: editDetails.version,
                    },
                    "PUT",
                  );
                else void mutate("tasks", task);
              }}
            >
              <label>
                Titolo attività
                <input
                  name="title"
                  defaultValue={editDetails?.title ?? ""}
                  autoFocus
                  required
                  maxLength={160}
                />
              </label>
              <label>
                Progetto
                <select
                  name="project_id"
                  disabled={editDetails?.shared}
                  defaultValue={
                    editDetails?.project_id || project || projects[0]?.id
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
                      editDetails?.due ||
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
                    defaultValue={editDetails?.priority || "Media"}
                  >
                    {priorities.map((priority) => (
                      <option key={priority}>{priority}</option>
                    ))}
                  </select>
                </label>
              </div>
              <TaskDetailsFields
                key={editDetails?.id ?? "new"}
                details={editDetails ?? undefined}
              />
              {editDetails &&
                !editDetails.shared &&
                byId.get(editDetails.project_id)?.joined && (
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
                          "tasks/" + editDetails.id + "/share",
                          { version: editDetails.version },
                          "PUT",
                        )
                      }
                    >
                      Condividi attività
                    </button>
                  </div>
                )}
              {editDetails && (
                <TaskHistory
                  shared={editDetails.shared}
                  key={workspace + editDetails.id}
                  path={
                    "workspaces/" +
                    workspace +
                    "/tasks/" +
                    editDetails.id +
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
                    : modal === "edit"
                      ? "Salva modifiche"
                      : "Crea attività"}
                </button>
              </footer>
            </form>
          )}
          {editDetails && (
            <TaskConversation
              key={workspace + "/" + editDetails.id}
              path={"workspaces/" + workspace + "/tasks/" + editDetails.id}
              timezone={profile?.timezone ?? "UTC"}
              expire={expire}
              refresh={refresh}
              storage={data.modules.storage}
              canUpload
            />
          )}
          {editDetails && (
            <TaskLinks
              key={workspace + editDetails.id}
              workspace={workspace}
              task={editDetails.id}
              modules={data.modules}
              project={byId.get(editDetails.project_id)}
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
