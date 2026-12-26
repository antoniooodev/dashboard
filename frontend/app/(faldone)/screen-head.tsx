import { t } from "../text";
import {
  AreaObject,
  EmblemObject,
  ProjectSolid,
  type Area,
  type Emblem,
  type ProjectLook,
} from "./art";

/**
 * The main panel of a screen. When the open sheets need its room it becomes a
 * spine, which keeps the way back.
 */
export function AreaPanel({
  label,
  title = label,
  object,
  project,
  spine,
  reopen,
  className = "",
  children,
  ...rest
}: {
  label: string;
  /** What the spine says, when it differs from the name of the region. */
  title?: React.ReactNode;
  object: Area;
  /** A project replaces the object of the area with its solid and color. */
  project?: ProjectLook;
  spine: boolean;
  reopen: () => void;
} & Omit<React.ComponentProps<"section">, "title">) {
  return (
    <section
      className={("panel " + className).trim()}
      aria-label={label}
      data-color={project?.color}
      data-spine={spine || undefined}
      {...rest}
    >
      {spine ? (
        <button type="button" className="spine" onClick={reopen}>
          {project ? (
            <ProjectSolid project={project} />
          ) : (
            <AreaObject name={object} />
          )}
          <span className="visually-hidden">{t("Back to")} </span>
          <span className="spine-title">{title}</span>
        </button>
      ) : (
        children
      )}
    </section>
  );
}

/** The head of a screen: the object of the area, the title and its actions. */
export function ScreenHead({
  object,
  title,
  summary,
  children,
}: {
  object: Emblem;
  title: React.ReactNode;
  summary?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="screen-head">
      <EmblemObject name={object} large />
      <div className="screen-title">
        <h1>{title}</h1>
        {summary && <p>{summary}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}
