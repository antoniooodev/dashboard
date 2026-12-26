import { AreaObject, type Area } from "./art";

/** The head of a screen: the object of the area, the title and its actions. */
export function ScreenHead({
  object,
  title,
  summary,
  children,
}: {
  object: Area;
  title: React.ReactNode;
  summary?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="screen-head">
      <AreaObject name={object} />
      <div className="screen-title">
        <h1>{title}</h1>
        {summary && <p>{summary}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}
