import { Icon } from "./icons";

/** The first page of an area made of sections: what each one holds now. */
export const Hub = ({ children }: { children: React.ReactNode }) => (
  <div className="screen-body hub">{children}</div>
);

export function HubCard({
  title,
  look,
  wide,
  action,
  children,
}: {
  title: string;
  /** Ink stands for the person or the place the area is about. */
  look?: "ink";
  wide?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      className={"hub-card" + (look === "ink" ? " night" : "")}
      data-wide={wide || undefined}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** One number that says how things are, with its words. */
export const HubFigure = ({
  value,
  children,
  look,
}: {
  value: React.ReactNode;
  children: React.ReactNode;
  look?: "red";
}) => (
  <p className="hub-figure" data-look={look}>
    <strong>{value}</strong>
    <span>{children}</span>
  </p>
);

/** The sections of a card, each with its present value. */
export function HubLinks<Id extends string>({
  links,
  choose,
}: {
  links: (
    | { id: Id; name: string; value?: React.ReactNode; look?: "ask" }
    | false
    | undefined
  )[];
  choose: (id: Id) => void;
}) {
  return (
    <ul className="hub-links">
      {links.map(
        (link) =>
          link && (
            <li key={link.id}>
              <button type="button" onClick={() => choose(link.id)}>
                <strong>{link.name}</strong>
                {link.value !== undefined && (
                  <span data-look={link.look}>{link.value}</span>
                )}
                <Icon name="forward" size={16} />
              </button>
            </li>
          ),
      )}
    </ul>
  );
}
