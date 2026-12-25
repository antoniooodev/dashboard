"use client";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowRight,
  Bell,
  Boxes,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Compass,
  DatabaseBackup,
  FileClock,
  Files,
  Flag,
  FolderClosed,
  FolderKanban,
  Layers3,
  LayoutDashboard,
  ListChecks,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Menu,
  MessageCircle,
  Moon,
  NotebookPen,
  Plus,
  Receipt,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
  Video,
  X,
} from "../icons";
import { MenuButton, MenuItem } from "../menu";
import { ProjectSwitcher } from "../project-switcher";
import { Brand } from "../logo";
import { PropertyChip } from "../composer-ui";
import {
  ComposerTabs,
  composerLabels,
  NoteComposer,
  type ComposerType,
} from "../composer";
import { parseQuickTask, type QuickTask } from "../quick-parse";
import { WorkspaceTeams } from "../workspace-teams";
import {
  WorkspaceAdministration,
  type AdministrationEntry,
} from "../workspace-administration";
import { ProfileAvatar, ProfileForm } from "../profile-form";
import { SecurityCenter, securityReturn } from "../security-center";
import { CalendarCreateForm } from "../calendar-create-form";
import { Meetings } from "../meetings";
import { WorkspaceChat } from "../workspace-chat";
import { CalendarEventDetail } from "../calendar-event-detail";
import { Notifications } from "../notifications";
import { EventReminders } from "../event-reminders";
import { DeadlineCalendar } from "../deadline-calendar";
import { TaskViews } from "../task-views";
import { TaskWorkflowSettings } from "../task-workflow";
import { ProjectTeam, FreshLogin } from "../project-team";
import { TaskHistory } from "../task-history";
import { TaskTabs } from "../task-tabs";
import { TaskLinks } from "../task-links";
import { TaskRelationships } from "../task-relationships";
import { TaskWorkLogs } from "../task-work-logs";
import {
  TaskDetailsFields,
  TaskProjectField,
  TaskRecurrenceFields,
} from "../task-details-fields";
import { TaskConversation } from "../task-conversation";
import { ProjectDetails, ProjectForm } from "../project-details";
import { ProjectPortfolio } from "../project-portfolio";
import { StorageLibrary } from "../storage-library";
import { Expenses } from "../expenses";
import { createNotePage, NotePages } from "../note-pages";
import { WorkspaceSearch } from "../workspace-search";
import { TaskNotes } from "../task-notes";
import { ActivityPanel } from "../activity";
import { DashboardMetrics } from "../dashboard-metrics";
import { DashboardReports } from "../dashboard-reports";
import { DashboardWidgets } from "../dashboard-widgets";
import {
  DraftTemplates,
  type NoteTemplateFields,
  type TaskTemplateFields,
} from "../draft-templates";
import {
  ApiError,
  calendarAudience,
  calendarDateLabel,
  displayDay,
  localEventDay,
  scheduleLabel,
  isOpenTask,
  priorities,
  projectStatusLabels,
  statusLabels,
  taskTransitionAllowed,
  request,
  type Profile,
  type Overview,
  type Project,
  type Task,
  type TaskDetails,
  type TaskFilter,
  type TaskStatus,
  type ChecklistItem,
} from "../model";

const pages = [
  ["Panoramica", LayoutDashboard],
  ["Progetti", FolderKanban],
  ["Le mie attività", ListChecks],
  ["Agenda", CalendarDays],
  ["Riunioni", Video],
  ["Chat", MessageCircle],
  ["Note", NotebookPen],
  ["File", Files],
  ["Spese", Receipt],
] as const;
/** Crea menu entries: icon, one-line hint and single-key shortcut. */
const createEntries: Record<
  ComposerType,
  { icon: React.ReactNode; hint: string; key: string }
> = {
  task: {
    icon: <ListChecks size={18} />,
    hint: "Con scadenza, persone e checklist",
    key: "C",
  },
  event: {
    icon: <CalendarDays size={18} />,
    hint: "In agenda, con invitati e sala",
    key: "E",
  },
  meeting: {
    icon: <Video size={18} />,
    hint: "Audio e video, adesso o più tardi",
    key: "M",
  },
  note: {
    icon: <NotebookPen size={18} />,
    hint: "Vuota o da un modello",
    key: "N",
  },
  expense: {
    icon: <Receipt size={18} />,
    hint: "Dalla ricevuta, poi la invii",
    key: "S",
  },
  project: {
    icon: <FolderKanban size={18} />,
    hint: "Con responsabile, team e date",
    key: "P",
  },
};
/** Rail labels: the full page name stays the accessible name. */
type Page = (typeof pages)[number][0];
const pageIcons = new Map(pages);
/** Sidebar sections. Each page appears only when its module is available. */
const navGroups: readonly (readonly [string | null, readonly Page[]])[] = [
  [null, ["Panoramica"]],
  ["Lavoro", ["Le mie attività", "Agenda", "Riunioni", "Progetti"]],
  ["Collabora", ["Chat", "Note", "File"]],
  ["Amministrazione", ["Spese"]],
];
/** Areas that the Settimana screen links to with the "area" parameter. */
const linkedAreas = new Map<string | null, Page>([
  ["progetti", "Progetti"],
  ["agenda", "Agenda"],
  ["note", "Note"],
  ["file", "File"],
  ["spese", "Spese"],
  ["messaggi", "Chat"],
  ["riunioni", "Riunioni"],
]);
const resourceId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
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
  | "note"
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
  placement = "center",
  header,
  onInput,
  close,
  children,
}: {
  title: string;
  titleLanguage?: Profile["language"];
  /** Wider panel for tables, editors and multi-section content. */
  wide?: boolean;
  /**
   * "side" docks a detail panel to the right edge; "top" anchors a command
   * palette near the top. Both become bottom sheets on phones.
   */
  placement?: "center" | "side" | "top" | "composer";
  /** Replaces the visible title, e.g. with the Composer type tabs. */
  header?: React.ReactNode;
  onInput?: React.FormEventHandler<HTMLDialogElement>;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const leaving = useRef<number | undefined>(undefined);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    // showModal() focuses the first control; React's autoFocus ran earlier
    // while the dialog was closed, so restore it for marked fields.
    d?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      window.clearTimeout(leaving.current);
      d?.close();
    };
  }, []);
  // Escape, the close button and a backdrop click play the exit before the
  // owner unmounts the dialog. Closes requested by the owner stay immediate.
  const dismiss = () => {
    const d = ref.current;
    if (!d || leaving.current !== undefined) return;
    d.dataset.state = "closing";
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    leaving.current = window.setTimeout(
      () => {
        // An owner that keeps the dialog mounted gets it back in its open state.
        leaving.current = undefined;
        delete d.dataset.state;
        close();
      },
      reduced ? 0 : 160,
    );
  };
  return (
    <dialog
      aria-label={title}
      className={
        [
          wide && "dialog-wide",
          placement === "side" && "dialog-side",
          placement === "top" && "dialog-top",
          placement === "composer" && "dialog-top dialog-composer",
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onInput={onInput}
      onKeyDown={(event) => {
        // Composer: ⌘↵ or Ctrl+Enter submits from any field.
        if (!header || event.key !== "Enter") return;
        if (!event.metaKey && !event.ctrlKey) return;
        const form = ref.current?.querySelector("form");
        if (!form) return;
        event.preventDefault();
        form.requestSubmit();
      }}
      onClick={(e) => {
        if (e.target === ref.current) dismiss();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2
            lang={titleLanguage}
            className={header ? "visually-hidden" : undefined}
          >
            {title}
          </h2>
          {header}
          <button
            className="icon-btn"
            onClick={dismiss}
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
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("notifications") === "1") {
      window.sessionStorage.setItem("forma-open-notifications", "1");
      url.searchParams.delete("notifications");
      window.history.replaceState(window.history.state, "", url);
    }
    if (
      auth === "ready" &&
      window.sessionStorage.getItem("forma-open-notifications") === "1"
    ) {
      window.sessionStorage.removeItem("forma-open-notifications");
      setModal("notifications");
    }
  }, [auth]);
  const [taskTemplate, setTaskTemplate] = useState<{
    fields: TaskTemplateFields;
    checklist: ChecklistItem[];
    startsOn: string | null;
    key: string;
    projectId?: string;
    due?: string;
  } | null>(null);
  const [quickTask, setQuickTask] = useState("");
  // Title typed in the Composer, carried over when the type changes.
  const [composerTitle, setComposerTitle] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [filter, setFilter] = useState<TaskFilter>("Aperte"),
    [refresh, setRefresh] = useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [administrationEntry, setAdministrationEntry] =
    useState<AdministrationEntry>({ section: "members" });
  const [showStorageUsage, setShowStorageUsage] = useState(false);
  const [startExpenseDraft, setStartExpenseDraft] = useState(false);
  const [requestedExpenseClaim, setRequestedExpenseClaim] = useState<{
    id: string;
  } | null>(null);
  const [creatingNote, setCreatingNote] = useState(false);
  const overviewNoteRequest = useRef<AbortController | null>(null);
  const overviewNoteKey = useRef<string | null>(null);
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
  const [meetingEntry, setMeetingEntry] = useState("");
  const [chatThread, setChatThread] = useState<{
    id: string;
    sequence?: number;
  } | null>(null);
  function openMeeting(id: string) {
    navigate("Riunioni");
    setMeetingEntry(id);
  }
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
  const [linkedTask, setLinkedTask] = useState("");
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
  const [account, setAccount] = useState(false);
  // Single-key shortcuts of the Crea menu; the handler is set each render.
  const shortcut = useRef<(key: string) => boolean>(() => false);
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [role='textbox'], dialog[open], [popover]",
        )
      )
        return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      if (shortcut.current(event.key.toLowerCase())) event.preventDefault();
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);
  const accountButton = useRef<HTMLButtonElement>(null);
  const accountPanel = useRef<HTMLDivElement>(null);
  // The selection highlight slides to the current page in the sidebar.
  const navigation = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const list = navigation.current;
    if (!list) return;
    const place = () => {
      const current = list.querySelector<HTMLElement>(
        'button[aria-current="page"]',
      );
      if (!current) {
        delete list.dataset.indicator;
        return;
      }
      list.style.setProperty("--nav-y", current.offsetTop + "px");
      list.style.setProperty("--nav-h", current.offsetHeight + "px");
      list.dataset.indicator = "";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    return () => observer.disconnect();
  }, [page, data, auth]);
  useEffect(() => {
    if (!account) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (accountPanel.current?.contains(target)) return;
      if (accountButton.current?.contains(target)) return;
      setAccount(false);
    }
    function keys(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setAccount(false);
      accountButton.current?.focus();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keys);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keys);
    };
  }, [account]);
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
        const returning = sessionStorage.getItem("faldone-return");
        sessionStorage.removeItem("faldone-return");
        if (
          returning &&
          /^\/(?:settimana|attivita|progetti|agenda|documenti|spese|messaggi|riunioni|cerca|amministrazione|piattaforma|profilo|accessi-ospite)(?:\?|$)/.test(
            returning,
          )
        ) {
          const sync = new URLSearchParams(location.search).get(
            "calendar_sync",
          );
          location.replace(
            returning +
              (sync ? "&calendar_sync=" + encodeURIComponent(sync) : ""),
          );
          return;
        }
        setProfile(p);
        const parameters = new URLSearchParams(location.search);
        const returnToNote = sessionStorage.getItem("note-return");
        sessionStorage.removeItem("note-return");
        const destination =
          parameters.size === 0 && returnToNote
            ? new URLSearchParams(returnToNote)
            : parameters;
        const wanted = destination.get("w");
        const pageId = destination.get("note");
        const availableWorkspace = p.workspaces.find((w) => w.id === wanted);
        setWorkspace(availableWorkspace?.id || p.workspaces[0]?.id || "");
        if (availableWorkspace && destination.has("calendar_sync"))
          setPage("Agenda");
        if (availableWorkspace) openLinkedScreen(destination);
        const room = destination.get("meeting_room");
        if (
          availableWorkspace &&
          room &&
          /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(room)
        ) {
          setPage("Riunioni");
          setMeetingEntry("room:" + room);
        }

        if (
          pageId &&
          /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(pageId)
        ) {
          if (availableWorkspace) {
            setPage("Note");
            setRequestedNote(pageId);
          } else {
            setError("La pagina non è disponibile.");
          }
        }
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
    if (!data || !linkedTask) return;
    const task = data.tasks.find(({ id }) => id === linkedTask);
    setLinkedTask("");
    if (task) {
      setEditing(task);
      setTaskDetails(null);
      setModal("edit");
    } else setError("L’attività non è più presente tra le tue assegnazioni.");
  }, [data, linkedTask]);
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
                      : previous === "Riunioni"
                        ? result.meetingsAvailable
                        : previous === "Chat"
                          ? result.modules.chat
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
  /** Opens the screen named by a link from the new interface, then clears the link. */
  function openLinkedScreen(link: URLSearchParams) {
    const id = (name: string) => {
      const value = link.get(name) ?? "";
      return resourceId.test(value) ? value : "";
    };
    const area = linkedAreas.get(link.get("area"));
    if (area) setPage(area);
    if (link.get("area") === "cerca") setModal("search");
    if (id("project")) {
      setPage("Le mie attività");
      setProject(id("project"));
    }
    if (id("task")) {
      setPage("Le mie attività");
      setLinkedTask(id("task"));
    }
    if (id("event")) {
      setPage("Agenda");
      openEvent(id("event"));
    }
    if (id("meeting")) {
      setPage("Riunioni");
      setMeetingEntry(id("meeting"));
    }
    if (id("thread")) {
      setPage("Chat");
      setChatThread({ id: id("thread") });
    }
    if (id("claim")) {
      setPage("Spese");
      setRequestedExpenseClaim({ id: id("claim") });
    }
    if (
      ["area", "project", "task", "event", "meeting", "thread", "claim"].some(
        (name) => link.has(name),
      )
    )
      history.replaceState(null, "", "?w=" + link.get("w"));
  }
  function navigate(next: Page, id = "") {
    overviewNoteRequest.current?.abort();
    setCreatingNote(false);
    if (next === "Panoramica" && page !== next) setRefresh((r) => r + 1);
    setPage(next);
    setShowStorageUsage(false);
    setStartExpenseDraft(false);
    setRequestedExpenseClaim(null);
    setRequestedNote("");
    setMeetingEntry("");
    setChatThread(null);
    setProject(id);
    setPicked(new Set());
    setNav(false);
    setModal(null);
    // The Strati sheet scrolls on its own above 840px; the window below.
    window.scrollTo(0, 0);
    document.getElementById("main-content")?.scrollTo(0, 0);
  }
  function switchWorkspace(id: string, destination: Page = "Panoramica") {
    generation.current++;
    overviewNoteKey.current = null;
    setWorkspace(id);
    setMeetingEntry("");
    setTeamProjectId("");
    setNeedsFresh(false);
    setCalendarDate("");
    setFilter("Aperte");
    setEditing(null);
    setData(null);
    setError("");
    setBusy(false);
    navigate(destination);
    history.replaceState(null, "", "?w=" + id);
  }
  async function createOverviewNote(fields?: NoteTemplateFields) {
    const controller = new AbortController();
    overviewNoteRequest.current = controller;
    overviewNoteKey.current ??= crypto.randomUUID();
    setCreatingNote(true);
    setError("");
    try {
      const { id } = await createNotePage(
        workspace,
        overviewNoteKey.current,
        fields ? JSON.stringify({ ...fields, parent_id: null }) : undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      overviewNoteKey.current = null;
      navigate("Note");
      setRequestedNote(id);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile creare la pagina. Riprova.");
    } finally {
      if (overviewNoteRequest.current === controller) {
        overviewNoteRequest.current = null;
        setCreatingNote(false);
      }
    }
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
        e.status === 422 &&
        method === "PATCH" &&
        route.startsWith("tasks/")
      ) {
        setError("Il flusso di lavoro attuale non consente questo passaggio.");
        setRefresh((r) => r + 1);
      } else if (
        e instanceof ApiError &&
        e.status === 404 &&
        route === "projects"
      ) {
        setError(
          "Il team selezionato non è più disponibile. Verifica la scelta e riprova.",
        );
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
        const parameters = new URLSearchParams(location.search);
        const w = parameters.get("w");
        const note = parameters.get("note");
        const room = parameters.get("meeting_room");
        if (w) {
          const destination = new URLSearchParams({ w });
          if (note) destination.set("note", note);
          if (room) destination.set("meeting_room", room);
          sessionStorage.setItem("note-return", destination.toString());
        }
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
        <Brand />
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
  const pageAvailable = (title: Page) =>
    title === "Panoramica" ||
    Boolean(
      title === "File"
        ? data?.modules.storage
        : title === "Note"
          ? data?.modules.notes
          : title === "Spese"
            ? data?.modules.finance
            : title === "Progetti"
              ? data?.modules.projects
              : title === "Agenda"
                ? data?.modules.tasks || data?.modules.calendar
                : title === "Riunioni"
                  ? data?.meetingsAvailable
                  : title === "Chat"
                    ? data?.modules.chat
                    : data?.modules.tasks,
    );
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
  const openTasksByProject = new Map<string, number>();
  for (const task of due)
    openTasksByProject.set(
      task.project_id,
      (openTasksByProject.get(task.project_id) ?? 0) + 1,
    );
  const createProject =
    page === "Progetti" || !projects.length || !data?.modules.tasks;
  const canCreate =
    data && (createProject ? data.canCreateProject : data.modules.tasks);
  const canCreateTask = projects.length > 0;
  const composerTypes = (
    [
      data?.modules.tasks && canCreateTask && "task",
      data?.modules.calendar && "event",
      data?.canScheduleMeeting && "meeting",
      data?.modules.notes && "note",
      data?.modules.finance && "expense",
      data?.canCreateProject && "project",
    ] as const
  ).filter(Boolean) as ComposerType[];
  const composerType: ComposerType | null =
    modal === "task"
      ? "task"
      : modal === "event"
        ? "event"
        : modal === "project"
          ? "project"
          : modal === "note"
            ? "note"
            : null;
  shortcut.current = (key) => {
    if (nav || modal) return false;
    const type = composerTypes.find(
      (entry) => createEntries[entry].key.toLowerCase() === key,
    );
    if (type) {
      openComposer(type, "");
      return true;
    }
    if (key === "u" && data?.modules.storage) {
      navigate("File");
      return true;
    }
    return false;
  };
  /** Opens the Composer on a type; the typed title travels with it. */
  function openComposer(type: ComposerType, title = composerTitle) {
    setError("");
    setComposerTitle(title);
    if (type === "task") openNewTask(title);
    else if (type === "event" || type === "project" || type === "note")
      setModal(type);
    else if (type === "meeting") openMeeting("new");
    else {
      navigate("Spese");
      setStartExpenseDraft(true);
    }
  }
  /** Applies one status to every selected task, one request each. */
  function canSetSelectedStatus(status: TaskStatus) {
    return tasks.every(
      (task) =>
        !picked.has(task.id) ||
        taskTransitionAllowed(data?.taskWorkflow, task.status, status),
    );
  }

  async function bulkStatus(status: TaskStatus) {
    if (!canSetSelectedStatus(status)) return;
    const targets = tasks.filter((task) => picked.has(task.id));
    setPicked(new Set());
    for (const task of targets)
      await mutate(
        "tasks/" + task.id,
        { status, version: task.version },
        "PATCH",
      );
  }
  /** Opens the new-task form, optionally prefilled from the quick bar. */
  function openNewTask(quick: QuickTask | string = "") {
    const { title, projectId, priority, due } =
      typeof quick === "string" ? ({ title: quick } as QuickTask) : quick;
    setError("");
    setNeedsFresh(false);
    setTaskTemplate(
      title || projectId || due
        ? {
            projectId,
            due,
            fields: {
              title,
              priority: priority ?? "Media",
              description: "",
              tags: [],
              checklist: [],
              milestone: false,
              estimated_minutes: null,
            },
            checklist: [],
            startsOn: null,
            key: crypto.randomUUID(),
          }
        : null,
    );
    setModal("task");
  }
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
        {page === "Le mie attività" && (
          <input
            type="checkbox"
            className="task-pick"
            aria-label={"Seleziona " + t.title}
            checked={picked.has(t.id)}
            onChange={(event) => {
              const next = new Set(picked);
              if (event.target.checked) next.add(t.id);
              else next.delete(t.id);
              setPicked(next);
            }}
          />
        )}
        <button
          className="check"
          disabled={
            busy ||
            !taskTransitionAllowed(
              data?.taskWorkflow,
              t.status,
              isOpenTask(t) ? "done" : "todo",
            )
          }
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
            {t.milestone && <> · Traguardo</>}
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
  function projectRow(p: Project, portfolio = false) {
    const counts = (portfolio && p.visible_progress) || p;
    const progress = counts.total
      ? Math.round((counts.completed / counts.total) * 100)
      : 0;
    const dateRange = [
      p.starts_on && "Inizio " + displayDay(p.starts_on),
      p.ends_on && "Fine " + displayDay(p.ends_on),
    ].filter(Boolean);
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
          {portfolio && (
            <small>
              {[
                projectStatusLabels[p.status],
                p.workspace_team?.name,
                ...dateRange,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          )}
        </div>
        {(!portfolio || p.visible_progress) && (
          <div className="progress">
            <span>{progress}%</span>
            <i>
              <b className={p.color} style={{ width: progress + "%" }} />
            </i>
          </div>
        )}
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
  const createItems = data && (
    <>
      {composerTypes.map((type) => {
        const entry = createEntries[type];
        return (
          <MenuItem
            key={type}
            icon={entry.icon}
            hint={entry.hint}
            shortcut={entry.key}
            disabled={type === "note" && creatingNote}
            onSelect={() => openComposer(type, "")}
          >
            {composerLabels[type]}
          </MenuItem>
        );
      })}
      {data.modules.storage && (
        <MenuItem
          icon={<Files size={16} />}
          hint="Carica o crea cartelle"
          shortcut="U"
          onSelect={() => navigate("File")}
        >
          File o cartella
        </MenuItem>
      )}
      {data.modules.chat && (
        <MenuItem
          icon={<MessageCircle size={16} />}
          hint="Diretta o di gruppo"
          onSelect={() => navigate("Chat")}
        >
          Conversazione
        </MenuItem>
      )}
    </>
  );
  return (
    <div
      className="shell"
      data-workspace-accent={data?.branding?.palette ?? undefined}
    >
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
        <Brand>
          {nav && (
            <button
              className="drawer-close icon-btn"
              aria-label="Chiudi menu"
              onClick={() => setNav(false)}
            >
              <X size={18} />
            </button>
          )}
        </Brand>
        <div className="workspace">
          <span className="workspace-avatar" aria-hidden="true">
            {data?.branding?.logo_revision ? (
              <img
                src={
                  "/api/v1/workspaces/" +
                  workspace +
                  "/branding/logo?v=" +
                  data.branding.logo_revision
                }
                width={32}
                height={32}
                alt=""
              />
            ) : (
              (data?.branding?.monogram ?? (active?.name.charAt(0) || "W"))
            )}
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
        {data && (
          <MenuButton
            label="Crea"
            className="rail-create"
            menuClassName="create-menu"
            placement="right-start"
            content={createItems}
          >
            <Plus size={18} aria-hidden="true" />
            Crea
          </MenuButton>
        )}
        {data && projects.length > 0 && (
          <ProjectSwitcher
            projects={projects}
            selectedId={selected?.id ?? ""}
            openTasks={openTasksByProject}
            icon={(p) => <ProjectIcon p={p} />}
            disabled={!data.modules.tasks}
            open={(id) => navigate("Le mie attività", id)}
            showAll={() => navigate("Progetti")}
            create={
              data.canCreateProject
                ? () => openComposer("project", "")
                : undefined
            }
          />
        )}
        <nav aria-label="Navigazione principale" ref={navigation}>
          <span className="nav-indicator" aria-hidden="true" />
          {workspace && (
            <a href={"/settimana?w=" + workspace}>
              <CalendarDays size={18} aria-hidden="true" />
              <span className="nav-text">Settimana</span>
            </a>
          )}
          {navGroups.map(([group, titles]) => {
            const visible = titles.filter(pageAvailable);
            if (!visible.length) return null;
            return (
              <Fragment key={group ?? "home"}>
                {group && <div className="nav-group">{group}</div>}
                {visible.map((title) => {
                  const Icon = pageIcons.get(title) ?? LayoutDashboard;
                  return (
                    <button
                      key={title}
                      aria-current={page === title ? "page" : undefined}
                      onClick={() => navigate(title)}
                    >
                      <Icon
                        size={18}
                        filled={page === title}
                        aria-hidden="true"
                      />
                      <span className="nav-text">{title}</span>
                      {title === "Le mie attività" &&
                        Boolean(data?.metrics?.tasks?.dueSoon) && (
                          // Visual summary only: the overview metric states it.
                          <span className="nav-count" aria-hidden="true">
                            {data?.metrics?.tasks?.dueSoon}
                          </span>
                        )}
                    </button>
                  );
                })}
              </Fragment>
            );
          })}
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
        <div className="sidebar-foot">
          <button
            ref={accountButton}
            className="rail-account"
            aria-expanded={account}
            aria-controls="account-panel"
            onClick={() => setAccount(!account)}
          >
            <span aria-hidden="true">
              <ProfileAvatar
                name={profile?.name ?? ""}
                color={profile?.avatar_color ?? "violet"}
              />
            </span>
            <span className="rail-account-text">
              <strong>{profile?.name}</strong>
              <small>{active?.name}</small>
            </span>
            <span className="visually-hidden">Account e impostazioni</span>
            <ChevronsUpDown size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="rail-theme"
            aria-label={dark ? "Tema chiaro" : "Tema scuro"}
            title={dark ? "Passa al tema chiaro" : "Passa al tema scuro"}
            onClick={theme}
          >
            {dark ? (
              <Sun size={18} aria-hidden="true" />
            ) : (
              <Moon size={18} aria-hidden="true" />
            )}
          </button>
        </div>
        <div
          id="account-panel"
          ref={accountPanel}
          className={account ? "side-bottom open" : "side-bottom"}
          onClick={(event) => {
            if ((event.target as Element).closest("a,button"))
              setAccount(false);
          }}
        >
          {profile?.personal_vault_preview_url && (
            <a href={profile.personal_vault_preview_url} rel="noreferrer">
              <LockKeyhole size={17} aria-hidden="true" />
              {profileLanguage === "en" ? "Personal Vault" : "Vault personale"}
            </a>
          )}
          {profile?.platform_ownership_role === "owner" && (
            <a href="/panoramica-piattaforma">
              <LayoutDashboard size={17} aria-hidden="true" />
              Panoramica piattaforma
            </a>
          )}
          {profile?.platform_ownership_role && (
            <a href="/ruoli-piattaforma">
              <ShieldCheck size={17} aria-hidden="true" />
              {profile.platform_ownership_role === "owner"
                ? "Ruoli e deleghe"
                : "Successione Owner"}
            </a>
          )}
          {Boolean(profile?.delegated_workspaces?.length) && (
            <a href="/ruoli-workspace">
              <ShieldCheck size={17} aria-hidden="true" /> Ruoli assegnati
            </a>
          )}
          {profile?.has_guest_projects && (
            <a href="/accessi-ospite">
              <Users size={17} aria-hidden="true" /> Accessi ospite
            </a>
          )}
          {profile?.can_manage_platform_workspaces && (
            <a href="/gestione-workspace">
              <Layers3 size={17} aria-hidden="true" />
              Gestione workspace
            </a>
          )}
          {profile?.can_manage_platform_holdings && (
            <a href="/gestione-holding">
              <Boxes size={17} aria-hidden="true" />
              Gestione holding
            </a>
          )}
          {profile?.can_read_platform_audit && (
            <a href="/audit-piattaforma">
              <FileClock size={17} aria-hidden="true" />
              Audit piattaforma
            </a>
          )}
          {profile?.can_read_platform_recovery && (
            <a href="/backup-e-ripristino">
              <DatabaseBackup size={17} aria-hidden="true" />
              Backup e ripristino
            </a>
          )}
          {(data?.canReadMemberDirectory ||
            data?.canReadMembershipAudit ||
            data?.canReadWorkspaceSettingsAudit ||
            data?.canManageInvitations ||
            data?.canManageWorkspaceTeams ||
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
          <button className="drawer-theme" onClick={theme}>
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
          {data && (
            <MenuButton
              label="Crea"
              buttonLabel="Crea"
              className="icon-btn topbar-create"
              menuClassName="create-menu"
              placement="bottom-end"
              content={createItems}
            >
              <Plus size={18} aria-hidden="true" />
            </MenuButton>
          )}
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
              {page !== "Chat" && (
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
              )}
              {/* The overview greeting is the visible title; the crumb and
                  assistive technology keep the page name. */}
              <h1
                className={
                  page === "Panoramica" ? "visually-hidden" : undefined
                }
              >
                {selected && page === "Le mie attività" ? selected.name : page}
              </h1>
              {page !== "Chat" && page !== "Panoramica" && (
                <p>
                  {page === "Agenda"
                    ? "Scadenze personali, eventi di progetto ed eventi aziendali."
                    : page === "Riunioni"
                      ? "Pianifica e partecipa alle riunioni del workspace."
                      : page === "File"
                        ? "Cartelle personali, di progetto e del workspace."
                        : page === "Note"
                          ? "Le tue pagine e quelle condivise con te nel workspace."
                          : page === "Spese"
                            ? "Gestisci le tue spese e le richieste di rimborso del workspace."
                            : page === "Progetti"
                              ? "Avanzamento delle tue attività per progetto."
                              : selected
                                ? "Le tue attività in questo progetto."
                                : "Gestisci le attività assegnate a te."}
                </p>
              )}
            </div>
            <div className="heading-actions">
              {page === "Le mie attività" && selected && (
                <>
                  {projectDetailsButton(selected)}
                  {teamButton(selected)}
                </>
              )}
              {page === "Agenda" && data?.modules.calendar && (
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
              {data?.canScheduleMeeting &&
                (page === "Agenda" ||
                  (page === "Riunioni" && meetingEntry === "")) && (
                  <button
                    className={page === "Riunioni" ? "primary" : "secondary"}
                    onClick={() => openMeeting("new")}
                  >
                    <Video size={17} aria-hidden="true" />
                    Nuova riunione
                  </button>
                )}
              {page !== "Panoramica" &&
                page !== "Riunioni" &&
                page !== "Chat" &&
                page !== "File" &&
                page !== "Note" &&
                page !== "Spese" &&
                canCreate && (
                  <button
                    className="primary"
                    onClick={() => {
                      setError("");
                      setNeedsFresh(false);
                      setTaskTemplate(null);
                      setModal(createProject ? "project" : "task");
                    }}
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
            profile?.has_guest_projects ? (
              <a href="/accessi-ospite">Apri i progetti condivisi con te</a>
            ) : (
              <p>Nessuna membership attiva.</p>
            )
          ) : !data && !error ? (
            <p role="status">Caricamento dei dati…</p>
          ) : null}
          {data && page === "Panoramica" && (
            <>
              <TodayHero
                name={profile?.name ?? ""}
                zone={profile?.timezone ?? "UTC"}
                dueSoon={data.metrics?.tasks?.dueSoon ?? null}
                dueThrough={data.metrics?.tasks?.dueThrough ?? null}
                events={data.modules.calendar ? data.upcomingEvents : []}
                pending={data.invitations.length + data.calendarUpdates.length}
                openEvent={openEvent}
                openMeeting={data.meetingsAvailable ? openMeeting : undefined}
                openTasks={
                  data.modules.tasks
                    ? () => navigate("Le mie attività")
                    : undefined
                }
              />
              <section className="quick-actions" aria-label="Crea">
                {canCreate && (
                  <button
                    className="quick-action"
                    onClick={() => {
                      setError("");
                      setNeedsFresh(false);
                      setTaskTemplate(null);
                      setModal(createProject ? "project" : "task");
                    }}
                  >
                    <span className="quick-action-icon">
                      {createProject ? (
                        <FolderKanban size={20} filled aria-hidden="true" />
                      ) : (
                        <ListChecks size={20} filled aria-hidden="true" />
                      )}
                    </span>
                    <span className="quick-action-text">
                      {createProject ? "Nuovo progetto" : "Nuova attività"}
                      <small aria-hidden="true">
                        {createProject
                          ? "Con obiettivo e squadra"
                          : "Con scadenza e persone"}
                      </small>
                    </span>
                  </button>
                )}
                {data.modules.calendar && (
                  <button
                    className="quick-action"
                    onClick={() => {
                      setError("");
                      setCalendarDate(today);
                      setModal("event");
                    }}
                  >
                    <span className="quick-action-icon">
                      <CalendarDays size={20} filled aria-hidden="true" />
                    </span>
                    <span className="quick-action-text">
                      Nuovo evento
                      <small aria-hidden="true">In agenda, con invitati</small>
                    </span>
                  </button>
                )}
                {data.canScheduleMeeting && (
                  <button
                    className="quick-action"
                    onClick={() => openMeeting("new")}
                  >
                    <span className="quick-action-icon">
                      <Video size={20} filled aria-hidden="true" />
                    </span>
                    <span className="quick-action-text">
                      Nuova riunione
                      <small aria-hidden="true">Con sala video</small>
                    </span>
                  </button>
                )}
                {data.modules.notes && (
                  <button
                    className="quick-action"
                    disabled={creatingNote}
                    onClick={() => openComposer("note", "")}
                  >
                    <span className="quick-action-icon">
                      <NotebookPen size={20} filled aria-hidden="true" />
                    </span>
                    <span className="quick-action-text">
                      Nuova nota
                      <small aria-hidden="true">Pagina a blocchi</small>
                    </span>
                  </button>
                )}
                {data.modules.finance && (
                  <button
                    className="quick-action"
                    onClick={() => {
                      navigate("Spese");
                      setStartExpenseDraft(true);
                    }}
                  >
                    <span className="quick-action-icon">
                      <Receipt size={20} filled aria-hidden="true" />
                    </span>
                    <span className="quick-action-text">
                      Nuova spesa
                      <small aria-hidden="true">Da una foto o un PDF</small>
                    </span>
                  </button>
                )}
              </section>
              {!Object.values(data.modules).some(Boolean) && (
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
              {data.modules.calendar && profile?.event_reminders && (
                <EventReminders
                  key={"reminders/" + workspace}
                  workspace={workspace}
                  minutes={profile.event_reminder_minutes ?? 15}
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
                              ) || calendarDateLabel(event)}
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
                          setCalendarDate(
                            event.event_day > today ? event.event_day : today,
                          );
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
                              calendarDateLabel(event)}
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
              <DashboardWidgets
                key={"widgets/" + workspace}
                workspace={workspace}
                layout={data.layout}
                projects={data.projects.filter(
                  (project) => project.joined || project.can_manage,
                )}
                expire={expire}
                reload={() => setRefresh((value) => value + 1)}
                saved={(layout) => {
                  setData((current) =>
                    current === data ? { ...current, layout } : current,
                  );
                  setRefresh((value) => value + 1);
                }}
                widgets={{
                  activity: data.modules.tasks && (
                    <ActivityPanel days={data.trend} />
                  ),
                  events: data.modules.calendar && (
                    <section className="card">
                      <header className="card-header">
                        <h2>
                          <CalendarDays aria-hidden="true" />
                          Prossimi eventi
                        </h2>
                        {more("Agenda", "Agenda")}
                      </header>
                      <div className="list">
                        {data.upcomingEvents.map((event) => (
                          <button
                            key={event.id}
                            className="agenda-row"
                            onClick={() => {
                              if (event.meeting_id && data.meetingsAvailable) {
                                openMeeting(event.meeting_id);
                                return;
                              }
                              setCalendarDate(
                                event.event_day > today
                                  ? event.event_day
                                  : today,
                              );
                              navigate("Agenda");
                              openEvent(event.id);
                            }}
                          >
                            <span className="row-body">
                              <strong>{event.title}</strong>
                              <small>
                                {event.meeting_id
                                  ? "Riunione"
                                  : calendarAudience(event, byId)}{" "}
                                ·{" "}
                                {scheduleLabel(
                                  event,
                                  profile?.timezone ?? "UTC",
                                ) || calendarDateLabel(event)}
                              </small>
                            </span>
                            <ChevronRight size={15} aria-hidden="true" />
                          </button>
                        ))}
                        {!data.upcomingEvents.length && (
                          <p className="empty">
                            Nessun evento nei prossimi 7 giorni.
                          </p>
                        )}
                      </div>
                    </section>
                  ),
                  tasks: data.modules.tasks && (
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
                  ),
                  deadlines: data.modules.tasks && (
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
                  ),
                  projects: data.modules.projects && (
                    <section className="card">
                      <header className="card-header">
                        <h2>
                          <FolderKanban />
                          Progetti
                        </h2>
                        {more("Tutti", "Progetti")}
                      </header>
                      <div className="list">
                        {projects.slice(0, 4).map((p) => projectRow(p))}
                        {!projects.length && (
                          <p className="empty">
                            {data.canCreateProject
                              ? "Crea il primo progetto del workspace."
                              : "Nessun progetto nel workspace."}
                          </p>
                        )}
                      </div>
                    </section>
                  ),
                }}
              />
              {data.modules.tasks &&
                data.modules.projects &&
                data.metrics?.tasks && (
                  <DashboardReports
                    key={"reports/" + workspace}
                    workspace={workspace}
                    projects={projects}
                    from={data.trend.at(-7)?.day ?? data.metrics.tasks.dueFrom}
                    today={data.metrics.tasks.dueFrom}
                    expire={expire}
                  />
                )}
            </>
          )}
          {data?.modules.storage && page === "File" && (
            <StorageLibrary
              workspace={workspace}
              key={workspace}
              refresh={refresh}
              timezone={profile?.timezone ?? "UTC"}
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
              timezone={profile?.timezone ?? "UTC"}
              refresh={refresh}
              expire={expire}
            />
          )}
          {data?.modules.finance && page === "Spese" && (
            <Expenses
              key={workspace + ":" + project}
              workspace={workspace}
              today={today}
              expire={expire}
              startWithNewDraft={startExpenseDraft}
              startProject={project}
              requestedClaim={requestedExpenseClaim}
              composerTabs={
                composerTypes.includes("expense")
                  ? (closeEditor) => (
                      <ComposerTabs
                        types={composerTypes}
                        active="expense"
                        select={(type) => {
                          closeEditor();
                          openComposer(type, "");
                        }}
                      />
                    )
                  : undefined
              }
            />
          )}
          {data && page === "Progetti" && (
            <ProjectPortfolio
              key={workspace}
              projects={projects}
              renderProject={(p) => (
                <div className="project-team-row" key={p.id}>
                  {projectRow(p, true)}
                  <div className="project-team-actions">
                    {projectDetailsButton(p)}
                    {teamButton(p)}
                  </div>
                </div>
              )}
            />
          )}
          {data?.meetingsAvailable && page === "Riunioni" && (
            <Meetings
              key={workspace}
              workspace={workspace}
              entry={meetingEntry}
              select={setMeetingEntry}
              projects={projects}
              allowWorkspaceScope={
                data.canPublishWorkspaceEvent && data.canReadMemberDirectory
              }
              zone={data.workspaceTimezone ?? profile?.timezone ?? "UTC"}
              expire={expire}
              changed={() => setRefresh((r) => r + 1)}
            />
          )}
          {data?.modules.chat && page === "Chat" && (
            <WorkspaceChat
              key={
                workspace +
                ":" +
                (chatThread?.id ?? "") +
                ":" +
                (chatThread?.sequence ?? "")
              }
              workspace={workspace}
              initialThread={chatThread?.id ?? ""}
              initialSequence={chatThread?.sequence}
              storageEnabled={data.modules.storage}
              zone={profile?.timezone ?? "UTC"}
              expire={expire}
              commands={[
                ...(data.modules.tasks && canCreateTask
                  ? [
                      {
                        name: "attività",
                        hint: "Crea un’attività con questo testo come titolo",
                        run: (text: string) => openNewTask(text),
                      },
                    ]
                  : []),
                ...(data.modules.calendar
                  ? [
                      {
                        name: "evento",
                        hint: "Aggiungi un evento in agenda",
                        run: () => {
                          setError("");
                          setModal("event");
                        },
                      },
                    ]
                  : []),
                ...(data.canScheduleMeeting
                  ? [
                      {
                        name: "riunione",
                        hint: "Pianifica una riunione",
                        run: () => openMeeting("new"),
                      },
                    ]
                  : []),
                ...(data.modules.notes
                  ? [
                      {
                        name: "nota",
                        hint: "Apri una nuova nota",
                        run: () => void createOverviewNote(),
                      },
                    ]
                  : []),
              ]}
            />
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
              createEvent={
                data.modules.calendar
                  ? (fields) => void mutate("calendar/events", fields)
                  : undefined
              }
              openCreate={(day) => {
                setError("");
                setCalendarDate(day);
                setModal("event");
              }}
            />
          )}
          {data && page === "Le mie attività" && canCreateTask && (
            <form
              className="quick-task"
              onSubmit={(event) => {
                event.preventDefault();
                const parsed = parseQuickTask(quickTask, projects, today);
                if (!parsed.title) return;
                if (!parsed.projectId && selected)
                  parsed.projectId = selected.id;
                setQuickTask("");
                openNewTask(parsed);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              <label className="quick-task-input">
                <span className="visually-hidden">Nuova attività rapida</span>
                <input
                  value={quickTask}
                  maxLength={240}
                  placeholder="Nuova attività… #progetto !priorità domani"
                  onChange={(event) => setQuickTask(event.target.value)}
                />
              </label>
              {quickTask.trim() &&
                (() => {
                  const parsed = parseQuickTask(quickTask, projects, today);
                  return (
                    <span className="quick-task-preview" aria-live="polite">
                      {parsed.projectId && (
                        <span className="chip">
                          {byId.get(parsed.projectId)?.name}
                        </span>
                      )}
                      {parsed.priority && (
                        <span className="chip">{parsed.priority}</span>
                      )}
                      {parsed.due && (
                        <span className="chip">{displayDay(parsed.due)}</span>
                      )}
                    </span>
                  );
                })()}
              <button className="secondary" disabled={!quickTask.trim()}>
                Continua
              </button>
            </form>
          )}
          {data?.taskWorkflow?.can_manage && page === "Le mie attività" && (
            <TaskWorkflowSettings
              key={workspace + "/task-workflow"}
              workspace={workspace}
              workflow={data.taskWorkflow}
              changed={() => setRefresh((r) => r + 1)}
              expire={expire}
            />
          )}
          {data && page === "Le mie attività" && picked.size > 0 && (
            <div
              className="selection-bar"
              role="toolbar"
              aria-label="Azioni sulle attività selezionate"
            >
              <strong>
                {picked.size === 1
                  ? "1 selezionata"
                  : picked.size + " selezionate"}
              </strong>
              <button
                type="button"
                className="secondary"
                disabled={busy || !canSetSelectedStatus("done")}
                onClick={() => void bulkStatus("done")}
              >
                Completa
              </button>
              <MenuButton
                label="Cambia stato"
                className="secondary"
                placement="top-start"
                disabled={busy}
                content={(
                  Object.entries(statusLabels) as [TaskStatus, string][]
                )
                  .filter(([status]) => canSetSelectedStatus(status))
                  .map(([status, label]) => (
                    <MenuItem
                      key={status}
                      onSelect={() => void bulkStatus(status)}
                    >
                      {label}
                    </MenuItem>
                  ))}
              >
                Stato
              </MenuButton>
              <button
                type="button"
                className="secondary"
                onClick={() => setPicked(new Set())}
              >
                Annulla selezione
              </button>
            </div>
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
              today={today}
              renderTask={taskRow}
              openTask={openTask}
              workflow={data.taskWorkflow}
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
        {data && (
          <nav className="tabbar" aria-label="Moduli principali">
            {(
              [
                ["Panoramica", LayoutDashboard, "Home", true],
                [
                  "Le mie attività",
                  ListChecks,
                  "Attività",
                  Boolean(data.modules.tasks),
                ],
                [
                  "Agenda",
                  CalendarDays,
                  "Agenda",
                  Boolean(data.modules.tasks || data.modules.calendar),
                ],
                ["Chat", MessageCircle, "Chat", Boolean(data.modules.chat)],
              ] as const
            )
              .filter(([, , , shown]) => shown)
              .map(([target, Icon, label]) => (
                <button
                  key={target}
                  type="button"
                  aria-current={page === target ? "page" : undefined}
                  onClick={() => navigate(target)}
                >
                  <Icon size={20} aria-hidden="true" />
                  {label}
                </button>
              ))}
            <button
              type="button"
              aria-controls="workspace-navigation"
              aria-expanded={nav}
              onClick={() => setNav(true)}
            >
              <Menu size={20} aria-hidden="true" />
              Altro
            </button>
          </nav>
        )}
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
              expire={expire}
            />
          )}
        </Overlay>
      )}
      {security && (
        <Overlay title="Centro sicurezza" wide close={() => setSecurity(null)}>
          <SecurityCenter
            accountId={profile?.account_id}
            onExpired={expire}
            timezone={profile?.timezone ?? "UTC"}
            notice={security.notice}
          />
        </Overlay>
      )}
      {modal === "notifications" && (
        <Overlay
          title="Notifiche"
          placement="side"
          close={() => setModal(null)}
        >
          <Notifications
            key={workspace}
            workspace={
              data?.modules.calendar ||
              data?.modules.tasks ||
              data?.modules.finance ||
              data?.modules.storage ||
              data?.modules.notes ||
              data?.modules.chat
                ? workspace
                : ""
            }
            zone={profile?.timezone ?? "UTC"}
            chatEnabled={Boolean(data?.modules.chat)}
            notesEnabled={Boolean(data?.modules.notes)}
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
              if (n.source === "finance") {
                await request(
                  `workspaces/${workspace}/finance/expenses/${n.resource_id}/claim`,
                  { signal },
                );
                if (signal.aborted) return;
                navigate("Spese");
                setRequestedExpenseClaim({ id: n.resource_id });
                return;
              }
              if (n.source === "storage") {
                const current = await request<Overview>(
                  `workspaces/${workspace}/overview`,
                  { signal },
                );
                if (signal.aborted) return;
                if (!current.modules.storage) throw new ApiError(404);
                setData(current);
                navigate("File");
                setShowStorageUsage(true);
                return;
              }
              if (n.source === "chat") {
                navigate("Chat");
                setChatThread({
                  id: n.resource_id,
                  sequence: n.message_sequence,
                });
                return;
              }
              if (n.source === "notes") {
                await request(
                  `workspaces/${workspace}/notes/${n.resource_id}`,
                  { signal },
                );
                if (signal.aborted) return;
                navigate("Note");
                setRequestedNote(n.resource_id);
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
            canManageWorkspaceTeams={Boolean(data?.canManageWorkspaceTeams)}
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
                              : modal === "note"
                                ? "Nuova nota"
                                : "Cerca nel workspace"
          }
          header={
            composerType && composerTypes.includes(composerType) ? (
              <ComposerTabs
                types={composerTypes}
                active={composerType}
                select={(type) => openComposer(type)}
              />
            ) : undefined
          }
          onInput={(event) => {
            const field = event.target as HTMLInputElement;
            if (
              composerType &&
              (field.name === "title" || field.name === "name")
            )
              setComposerTitle(field.value);
          }}
          wide={
            modal === "edit" ||
            modal === "projectDetails" ||
            modal === "team" ||
            modal === "taskDiscussion"
          }
          placement={
            composerType
              ? "composer"
              : modal === "search"
                ? "top"
                : modal === "edit" ||
                    modal === "notes" ||
                    modal === "taskDiscussion" ||
                    modal === "eventDetail" ||
                    modal === "projectDetails" ||
                    modal === "team"
                  ? "side"
                  : "center"
          }
          close={() => {
            setModal(null);
            setComposerTitle("");
          }}
        >
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {needsFresh && (modal === "edit" || modal === "task") && (
            <FreshLogin
              newTab={modal === "task"}
              confirmed={() => setNeedsFresh(false)}
            />
          )}
          {modal === "eventDetail" && data.modules.calendar ? (
            <CalendarEventDetail
              workspace={workspace}
              zone={profile?.timezone ?? "UTC"}
              refresh={refresh}
              key={workspace + eventId}
              path={"workspaces/" + workspace + "/calendar/events/" + eventId}
              projects={byId}
              expire={expire}
              openMeeting={data.meetingsAvailable ? openMeeting : undefined}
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
              initialTitle={composerTitle}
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
              <>
                <TaskTabs
                  key={workspace + "/discussion/" + discussion.id}
                  label="Discussione dell’attività"
                  tabs={[
                    {
                      id: "comments",
                      label: "Commenti",
                      render: () => (
                        <TaskConversation
                          key={workspace + discussion.id}
                          path={
                            "workspaces/" +
                            workspace +
                            "/tasks/" +
                            discussion.id
                          }
                          timezone={profile?.timezone ?? "UTC"}
                          expire={expire}
                          refresh={refresh}
                          storage={data.modules.storage}
                          canUpload={false}
                        />
                      ),
                    },
                    {
                      id: "hours",
                      label: "Ore lavorate",
                      render: () => (
                        <TaskWorkLogs
                          key={workspace + "/work-logs/" + discussion.id}
                          path={
                            "workspaces/" +
                            workspace +
                            "/tasks/" +
                            discussion.id
                          }
                          expire={expire}
                          refresh={refresh}
                        />
                      ),
                    },
                  ]}
                />
              </>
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
              workspaces={profile?.workspaces ?? []}
              modules={{
                ...data.modules,
                meetings: data.meetingsAvailable === true,
              }}
              refresh={refresh}
              expire={expire}
              openProject={(id, scope) => {
                if (scope !== workspace) switchWorkspace(scope);
                setDetailsProjectId(id);
                setError("");
                setModal("projectDetails");
              }}
              openNote={(id, scope) => {
                if (scope !== workspace) switchWorkspace(scope, "Note");
                else navigate("Note");
                setRequestedNote(id);
              }}
              openMeeting={(id, scope) => {
                if (scope === workspace) openMeeting(id);
                else {
                  switchWorkspace(scope, "Riunioni");
                  setMeetingEntry(id);
                }
              }}
              openMessage={(id, sequence, scope) => {
                if (scope !== workspace) switchWorkspace(scope, "Chat");
                else navigate("Chat");
                setChatThread({ id, sequence });
              }}
              renderTask={(task, scope) =>
                task.editable && scope === workspace ? (
                  taskRow(task)
                ) : (
                  <button
                    type="button"
                    className="agenda-row"
                    key={task.id}
                    onClick={() => {
                      if (scope !== workspace) switchWorkspace(scope);
                      if (task.editable) openTask(task, "edit");
                      else {
                        setDiscussion(task);
                        setError("");
                        setModal("taskDiscussion");
                      }
                    }}
                  >
                    <span className="row-body">
                      <strong>{task.title}</strong>
                      <small>
                        {scope === workspace &&
                          byId.has(task.project_id) &&
                          byId.get(task.project_id)?.name + " · "}
                        {displayDay(task.due)}
                      </small>
                    </span>
                  </button>
                )
              }
            />
          ) : modal === "note" ? (
            <NoteComposer
              workspace={workspace}
              expire={expire}
              initialTitle={composerTitle}
              busy={creatingNote}
              create={(fields) => {
                setModal(null);
                setComposerTitle("");
                void createOverviewNote(fields);
              }}
            />
          ) : modal === "project" ? (
            <ProjectForm
              initialName={composerTitle}
              key={workspace}
              workspace={workspace}
              teamsPath={"workspaces/" + workspace + "/projects/team-options"}
              expire={expire}
              busy={busy}
              onSave={(draft) => void mutate("projects", draft)}
              onCancel={() => setModal(null)}
            />
          ) : modal === "projectDetails" ? (
            <ProjectDetails
              key={workspace + detailsProjectId}
              teamsPath={"workspaces/" + workspace + "/projects/team-options"}
              canManage={byId.get(detailsProjectId)?.can_manage === true}
              path={
                "workspaces/" +
                workspace +
                "/projects/" +
                detailsProjectId +
                "/details"
              }
              expire={expire}
              changed={() => setRefresh((r) => r + 1)}
              openExpenses={() => navigate("Spese", detailsProjectId)}
              timezone={profile?.timezone ?? "UTC"}
              openResource={(resource) => {
                if (resource.kind === "note") {
                  navigate("Note");
                  setRequestedNote(resource.id);
                } else if (resource.kind === "event") {
                  if (resource.meeting_id && data.meetingsAvailable) {
                    openMeeting(resource.meeting_id);
                    return;
                  }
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
              className="composer-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                const fields = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                const {
                  share_with_project: shareProject,
                  milestone,
                  estimated_minutes: estimatedMinutes,
                  repeat_frequency: frequency,
                  repeat_interval: interval,
                  repeat_count: count,
                  ...taskFields
                } = fields;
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
                  ...taskFields,
                  starts_on: startsOn || null,
                  tags,
                  checklist,
                  milestone: milestone === "on",
                  estimated_minutes: estimatedMinutes
                    ? Number(estimatedMinutes)
                    : null,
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
                else
                  void mutate("tasks", {
                    ...task,
                    ...(shareProject === "on" && { share_with_project: true }),
                    ...(frequency && {
                      recurrence: {
                        frequency,
                        interval: Number(interval),
                        count: Number(count),
                      },
                    }),
                  });
              }}
            >
              {!editDetails && (
                <DraftTemplates<TaskTemplateFields>
                  key={workspace}
                  workspace={workspace}
                  kind="task"
                  expire={expire}
                  draft={(form) => {
                    const title = String(form.get("title") ?? "");
                    return {
                      name: title,
                      fields: {
                        title,
                        priority: form.get("priority"),
                        description: form.get("description"),
                        tags: String(form.get("tags"))
                          .split(",")
                          .map((tag) => tag.trim())
                          .filter(Boolean),
                        checklist: JSON.parse(String(form.get("checklist"))),
                        milestone: form.has("milestone"),
                        estimated_minutes: form.get("estimated_minutes")
                          ? Number(form.get("estimated_minutes"))
                          : null,
                      },
                    };
                  }}
                  apply={(fields, draft) =>
                    setTaskTemplate({
                      fields,
                      key: crypto.randomUUID(),
                      startsOn: String(draft.get("starts_on") ?? "") || null,
                      checklist: fields.checklist.map((text) => ({
                        id: crypto.randomUUID(),
                        text,
                        checked: false,
                      })),
                    })
                  }
                />
              )}
              <label className="composer-title">
                <span className="visually-hidden">Titolo attività</span>
                <input
                  key={"task-title/" + taskTemplate?.key}
                  name="title"
                  defaultValue={
                    editDetails?.title ?? taskTemplate?.fields.title ?? ""
                  }
                  autoFocus
                  required
                  maxLength={160}
                  placeholder="Che cosa c’è da fare?"
                  data-autofocus
                />
              </label>
              <TaskProjectField
                key={
                  "task-project-" +
                  (editDetails?.id ?? "new/" + (taskTemplate?.key ?? ""))
                }
                projects={projects}
                details={editDetails ?? undefined}
                initialProject={
                  editDetails?.project_id ||
                  taskTemplate?.projectId ||
                  selected?.id ||
                  projects[0]?.id ||
                  ""
                }
              />
              {(() => {
                const dueField = (
                  <input
                    type="date"
                    name="due"
                    key={"task-due/" + taskTemplate?.key}
                    defaultValue={
                      editDetails?.due ||
                      taskTemplate?.due ||
                      (page === "Agenda" && calendarDate) ||
                      today
                    }
                    required
                  />
                );
                const priorityField = (
                  <select
                    key={"task-priority/" + taskTemplate?.key}
                    name="priority"
                    defaultValue={
                      editDetails?.priority ??
                      taskTemplate?.fields.priority ??
                      "Media"
                    }
                  >
                    {priorities.map((priority) => (
                      <option key={priority}>{priority}</option>
                    ))}
                  </select>
                );
                return (
                  <>
                    <PropertyChip icon={<CalendarDays />} label="Scadenza">
                      {dueField}
                    </PropertyChip>
                    <PropertyChip icon={<Flag />} label="Priorità">
                      {priorityField}
                    </PropertyChip>
                  </>
                );
              })()}
              <TaskDetailsFields
                key={editDetails?.id ?? taskTemplate?.key ?? "new"}
                details={
                  editDetails ??
                  (taskTemplate
                    ? {
                        description: taskTemplate.fields.description,
                        tags: taskTemplate.fields.tags,
                        checklist: taskTemplate.checklist,
                        milestone: taskTemplate.fields.milestone,
                        estimated_minutes:
                          taskTemplate.fields.estimated_minutes ?? undefined,
                        starts_on: taskTemplate.startsOn,
                      }
                    : undefined)
                }
              />
              {!editDetails && <TaskRecurrenceFields />}
              {editDetails &&
                !editDetails.shared &&
                byId.get(editDetails.project_id)?.joined && (
                  <div className="task-sharing">
                    <p>
                      Condividi questa attività con i gestori del progetto per
                      consentirne la riassegnazione. Gli appunti restano
                      personali. Il passaggio rimuove le relazioni con le altre
                      attività private.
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
            <TaskRelationships
              key={workspace + "/relationships/" + editDetails.id}
              workspace={workspace}
              task={editDetails}
              activities={tasks}
              open={(task) => openTask(task, "edit")}
              expire={expire}
              changed={() => setRefresh((refresh) => refresh + 1)}
            />
          )}
          {editDetails && (
            <TaskTabs
              key={workspace + "/tabs/" + editDetails.id}
              label="Sezioni dell’attività"
              tabs={[
                {
                  id: "comments",
                  label: data.modules.storage
                    ? "Commenti e allegati"
                    : "Commenti",
                  render: () => (
                    <TaskConversation
                      key={workspace + "/" + editDetails.id}
                      path={
                        "workspaces/" + workspace + "/tasks/" + editDetails.id
                      }
                      timezone={profile?.timezone ?? "UTC"}
                      expire={expire}
                      refresh={refresh}
                      storage={data.modules.storage}
                      canUpload
                    />
                  ),
                },
                {
                  id: "links",
                  label: "Collegamenti",
                  render: () => (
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
                      openMeeting={
                        data.meetingsAvailable ? openMeeting : undefined
                      }
                    />
                  ),
                },
                {
                  id: "hours",
                  label: "Ore lavorate",
                  render: () => (
                    <TaskWorkLogs
                      key={workspace + "/work-logs/" + editDetails.id}
                      path={
                        "workspaces/" + workspace + "/tasks/" + editDetails.id
                      }
                      expire={expire}
                      refresh={refresh}
                    />
                  ),
                },
                {
                  id: "history",
                  label: editDetails.shared
                    ? "Cronologia attività"
                    : "Cronologia degli stati",
                  render: () => (
                    <TaskHistory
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
                  ),
                },
              ]}
            />
          )}
        </Overlay>
      )}
    </div>
  );
}

/**
 * Top of the Overview: a greeting, the day in one line and the next timed
 * event with a direct way in. Everything else stays in the widgets below.
 */
function TodayHero({
  name,
  zone,
  dueSoon,
  dueThrough,
  events,
  pending,
  openEvent,
  openMeeting,
  openTasks,
}: {
  name: string;
  zone: string;
  dueSoon: number | null;
  dueThrough: string | null;
  events: Overview["upcomingEvents"];
  /** Invitations and event updates waiting for an answer. */
  pending: number;
  openEvent: (id: string) => void;
  openMeeting?: (id: string) => void;
  openTasks?: () => void;
}) {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: zone,
    }).format(new Date()),
  );
  const greeting =
    hour >= 5 && hour < 12
      ? "Buongiorno"
      : hour >= 12 && hour < 18
        ? "Buon pomeriggio"
        : "Buonasera";
  const now = Date.now();
  const next = events.find(
    (event) => event.ends_at && Date.parse(event.ends_at) > now,
  );
  const minutes = next?.starts_at
    ? Math.round((Date.parse(next.starts_at) - now) / 60000)
    : null;
  const soon =
    minutes === null
      ? ""
      : minutes <= 0
        ? "In corso"
        : minutes < 60
          ? "Fra " + minutes + " min"
          : minutes < 24 * 60
            ? "Fra " + Math.round(minutes / 60) + " h"
            : "";
  const parts = [
    dueSoon !== null &&
      (dueSoon === 1
        ? "1 attività in scadenza"
        : dueSoon + " attività in scadenza") +
        (dueThrough ? " entro " + displayDay(dueThrough) : ""),
    events.length > 0 &&
      (events.length === 1
        ? "1 evento in arrivo"
        : events.length + " eventi in arrivo"),
  ].filter(Boolean);
  const showNotices = () =>
    document.querySelector(".assignment-notices")?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
  return (
    <section className="today" aria-labelledby="today-greeting">
      <div className="today-intro">
        <h2 id="today-greeting">
          {greeting}
          {name ? ", " + name.split(" ")[0] : ""}
        </h2>
        {parts.length > 0 && <p>{parts.join(" · ")}</p>}
      </div>
      <div className="today-cards">
        {next && (
          <article className="today-card" aria-label="Prossimo evento">
            <span className="today-card-kind accent">
              <span className="today-card-icon">
                {next.meeting_id ? (
                  <Video size={20} filled aria-hidden="true" />
                ) : (
                  <CalendarDays size={20} filled aria-hidden="true" />
                )}
              </span>
              {soon || "Prossimo"}
            </span>
            <span className="today-card-body">
              <strong>{next.title}</strong>
              <small>
                {next.starts_at
                  ? scheduleLabel(next, zone)
                  : calendarDateLabel(next)}
              </small>
            </span>
            <span className="today-card-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => openEvent(next.id)}
              >
                Apri
              </button>
              {next.meeting_id && openMeeting && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => openMeeting(next.meeting_id as string)}
                >
                  Entra
                </button>
              )}
            </span>
          </article>
        )}
        {dueSoon !== null && openTasks && (
          <article className="today-card" aria-label="Attività in scadenza">
            <span className="today-card-kind">
              <span className="today-card-icon">
                <ListChecks size={20} filled aria-hidden="true" />
              </span>
              Attività
            </span>
            <span className="today-card-body">
              <strong>
                {dueSoon === 0
                  ? "Niente in scadenza"
                  : dueSoon === 1
                    ? "1 in scadenza"
                    : dueSoon + " in scadenza"}
              </strong>
              <small>
                {dueThrough
                  ? "Entro " + displayDay(dueThrough)
                  : "Nei prossimi giorni"}
              </small>
            </span>
            <span className="today-card-actions">
              <button type="button" className="secondary" onClick={openTasks}>
                Apri le attività
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </span>
          </article>
        )}
        {pending > 0 && (
          <article className="today-card" aria-label="Da confermare">
            <span className="today-card-kind">
              <span className="today-card-icon">
                <Bell size={20} filled aria-hidden="true" />
              </span>
              Da confermare
            </span>
            <span className="today-card-body">
              <strong>
                {pending === 1
                  ? "1 invito o aggiornamento"
                  : pending + " inviti e aggiornamenti"}
              </strong>
              <small>Rispondi senza lasciare la panoramica</small>
            </span>
            <span className="today-card-actions">
              <button type="button" className="secondary" onClick={showNotices}>
                Vedi
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </span>
          </article>
        )}
      </div>
    </section>
  );
}
