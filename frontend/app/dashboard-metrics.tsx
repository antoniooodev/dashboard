import {
  CalendarDays,
  CircleCheck,
  ClipboardList,
  Database,
  FolderKanban,
  Mail,
  TriangleAlert,
  UserCheck,
  UserMinus,
  Users,
  type IconComponent,
} from "./icons";
import { useId, type ReactNode } from "react";
import { displayDay, type Overview, type TaskFilter } from "./model";
import type { AdministrationEntry } from "./workspace-administration";
import { storageCapacityNotice } from "./storage-capacity";

const bytes = new Intl.NumberFormat("it-IT", {
  notation: "compact",
  style: "unit",
  unit: "byte",
  maximumFractionDigits: 1,
});

function Metric({
  icon: Icon,
  title,
  value,
  detail,
  warning,
  open,
}: {
  icon: IconComponent;
  title: string;
  value: string | number;
  detail: string;
  warning?: string;
  open: () => void;
}) {
  return (
    <button className="metric" onClick={open}>
      <span className="metric-label">
        <span className="metric-icon">
          <Icon size={17} aria-hidden="true" />
        </span>
        {title}
      </span>
      <strong>{value}</strong>
      <small>{detail}</small>
      {warning && (
        <small className="metric-warning">
          <TriangleAlert size={14} aria-hidden="true" />
          {warning}
        </small>
      )}
    </button>
  );
}

function MetricGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="metric-group" role="group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div className="metrics">{children}</div>
    </div>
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
  const storageUsed = storage ? BigInt(storage.usedBytes) : 0n;
  const storageQuota = storage ? BigInt(storage.quotaBytes) : 0n;

  const work = (projects !== null || tasks) && (
    <>
      {projects !== null && (
        <Metric
          icon={FolderKanban}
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
            title="Attività aperte"
            value={tasks.open}
            detail="Nel tuo carico di lavoro"
            open={() => openTasks("Aperte")}
          />
          <Metric
            icon={CircleCheck}
            title="Completate"
            value={tasks.completed}
            detail="Nel tuo carico di lavoro"
            open={() => openTasks("Completate")}
          />
          <Metric
            icon={CalendarDays}
            title="In scadenza"
            value={tasks.dueSoon}
            detail={`${displayDay(tasks.dueFrom)} – ${displayDay(tasks.dueThrough)}`}
            open={() => openTasks("In scadenza")}
          />
        </>
      )}
    </>
  );
  const workspace = (storage || members || pendingInvitations !== null) && (
    <>
      {storage && (
        <Metric
          icon={Database}
          title="Spazio utilizzato"
          value={bytes.format(storageUsed)}
          detail={`Quota ${bytes.format(storageQuota)}`}
          warning={storageCapacityNotice(storageUsed, storageQuota)}
          open={openStorage}
        />
      )}
      {members && (
        <>
          <Metric
            icon={Users}
            title="Membri registrati"
            value={members.registered}
            detail="Tutte le membership"
            open={() => openAdministration({ section: "members" })}
          />
          <Metric
            icon={UserCheck}
            title="Membri attivi"
            value={members.active}
            detail="Accesso attivo"
            open={() =>
              openAdministration({ section: "members", status: "active" })
            }
          />
          <Metric
            icon={UserMinus}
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
          title="Inviti in attesa"
          value={pendingInvitations}
          detail="Inviti validi da accettare"
          open={() =>
            openAdministration({ section: "invitations", status: "pending" })
          }
        />
      )}
    </>
  );

  return (
    <section
      className="dashboard-metrics"
      aria-label="Indicatori del workspace"
    >
      <p className="metric-snapshot">
        Dati al <time dateTime={snapshotAt}>{updated}</time>
      </p>
      {work && <MetricGroup title="Progetti e attività">{work}</MetricGroup>}
      {workspace && <MetricGroup title="Workspace">{workspace}</MetricGroup>}
    </section>
  );
}
