import { EmblemObject, type Emblem, type ProjectLook } from "./art";

/** The main panel of a screen. */
export function AreaPanel({
  label,
  project,
  className = "",
  children,
  ...rest
}: {
  label: string;
  /** The project gives the panel its color. */
  project?: ProjectLook;
} & React.ComponentProps<"section">) {
  return (
    <section
      className={("panel " + className).trim()}
      aria-label={label}
      data-color={project?.color}
      {...rest}
    >
      {children}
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
