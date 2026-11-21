import {
  CalendarDays,
  CircleCheck,
  ClipboardList,
  Database,
  FolderKanban,
  Mail,
  UserCheck,
  UserMinus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { displayDay, type Overview, type TaskFilter } from "./model";
import type { AdministrationEntry } from "./workspace-administration";

const bytes = new Intl.NumberFormat("it-IT", {
  notation: "compact",
  style: "unit",
  unit: "byte",
  maximumFractionDigits: 1,
});

function Metric({
  icon: Icon,
  color,
  title,
  value,
  detail,
  open,
}: {
  icon: LucideIcon;
  color: string;
  title: string;
  value: string | number;
  detail: string;
  open: () => void;
}) {
  return (
    <button className="metric" onClick={open}>
      <span className="metric-label">
        <span className={"metric-icon " + color}>
          <Icon size={17} aria-hidden="true" />
        </span>
        {title}
      </span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </button>
  );
}

export function DashboardMetrics({
  metrics,
  timezone,
  openProjects,
  openTasks,
  openStorage,
  openAdministration,
}: {
  metrics: Overview["metrics"];
  timezone: string;
  openProjects: () => void;
  openTasks: (filter: TaskFilter) => void;
  openStorage: () => void;
  openAdministration: (entry: AdministrationEntry) => void;
}) {
  const {
    projects,
    tasks,
    storage,
    members = null,
    pendingInvitations = null,
    snapshotAt,
  } = metrics;
  if (
    projects === null &&
    !tasks &&
    !storage &&
    !members &&
    pendingInvitations === null
  )
    return null;
  const updated = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timezone,
  }).format(new Date(snapshotAt));

  return (
    <section
      className="dashboard-metrics"
      aria-label="Indicatori del workspace"
    >
      <p className="metric-snapshot">
        Dati al <time dateTime={snapshotAt}>{updated}</time>
      </p>
      <div className="metrics">
        {projects !== null && (
          <Metric
            icon={FolderKanban}
            color="violet"
            title="Progetti"
            value={projects}
            detail="Visibili nel workspace"
            open={openProjects}
          />
        )}
        {tasks && (
          <>
            <Metric
              icon={ClipboardList}
              color="blue"
              title="Attività aperte"
              value={tasks.open}
              detail="Nel tuo carico di lavoro"
              open={() => openTasks("Aperte")}
            />
            <Metric
              icon={CircleCheck}
              color="teal"
              title="Completate"
              value={tasks.completed}
              detail="Nel tuo carico di lavoro"
              open={() => openTasks("Completate")}
            />
            <Metric
              icon={CalendarDays}
              color="amber"
              title="In scadenza"
              value={tasks.dueSoon}
              detail={`${displayDay(tasks.dueFrom)} – ${displayDay(tasks.dueThrough)}`}
              open={() => openTasks("In scadenza")}
            />
          </>
        )}
        {storage && (
          <Metric
            icon={Database}
            color="violet"
            title="Spazio utilizzato"
            value={bytes.format(BigInt(storage.usedBytes))}
            detail={`Quota ${bytes.format(BigInt(storage.quotaBytes))}`}
            open={openStorage}
          />
        )}
        {members && (
          <>
            <Metric
              icon={Users}
              color="violet"
              title="Membri registrati"
              value={members.registered}
              detail="Tutte le membership"
              open={() => openAdministration({ section: "members" })}
            />
            <Metric
              icon={UserCheck}
              color="teal"
              title="Membri attivi"
              value={members.active}
              detail="Accesso attivo"
              open={() =>
                openAdministration({ section: "members", status: "active" })
              }
            />
            <Metric
              icon={UserMinus}
              color="amber"
              title="Membri sospesi"
              value={members.suspended}
              detail="Accesso sospeso"
              open={() =>
                openAdministration({ section: "members", status: "suspended" })
              }
            />
          </>
        )}
        {pendingInvitations !== null && (
          <Metric
            icon={Mail}
            color="blue"
            title="Inviti in attesa"
            value={pendingInvitations}
            detail="Inviti validi da accettare"
            open={() => openAdministration({ section: "invitations" })}
          />
        )}
      </div>
    </section>
  );
}
