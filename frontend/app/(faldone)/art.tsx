import { isProjectColor, projectShape, type Shape } from "./shapes";

/** Red marks the part of a picture that takes the color. One picture serves every color. */
const tints: Record<string, string> = {
  blue: "2c55ee",
  violet: "7147c4",
  teal: "0c8176",
  amber: "f26f36",
  rose: "cf3478",
  sky: "3aa7dc",
  green: "457d1f",
  earth: "96573a",
  none: "e9e8e5",
};
const gain = 1.25;
const matrix = (color: string) =>
  [0, 2, 4]
    .map((at) => {
      const level = (gain * Number.parseInt(color.slice(at, at + 2), 16)) / 255;
      return `${level.toFixed(4)} ${(1 - level).toFixed(4)} 0 0 0`;
    })
    .join(" ") + " 0 0 0 1 0";

/** The filters behind `Solid`. The layout renders them once for every screen. */
export function Tints() {
  return (
    <svg className="tints" width="0" height="0" aria-hidden="true">
      {Object.entries(tints).map(([name, color]) => (
        <filter
          key={name}
          id={"tint-" + name}
          colorInterpolationFilters="sRGB"
          x="0"
          y="0"
          width="1"
          height="1"
        >
          <feColorMatrix values={matrix(color)} />
        </filter>
      ))}
    </svg>
  );
}

/** A solid of the library. The name always stands beside it, so it is decorative. */
export function Solid({
  shape,
  color = "none",
  large = false,
  className = "",
}: {
  shape: Shape;
  color?: string;
  /** Lists use the small picture. Heads and cards ask for the large one. */
  large?: boolean;
  className?: string;
}) {
  return (
    <img
      className={"solid " + className}
      src={`/art/shapes/${large ? "" : "small/"}${shape}.webp`}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      style={{ filter: `url(#tint-${isProjectColor(color) ? color : "none"})` }}
    />
  );
}

/** What a project needs to be recognized: its color and its solid. */
export interface ProjectLook {
  color: string;
  shape?: string | null;
}
export const ProjectSolid = ({
  project,
  ...rest
}: {
  project: ProjectLook;
  large?: boolean;
  className?: string;
}) => <Solid shape={projectShape(project)} color={project.color} {...rest} />;

export type Area =
  | "week"
  | "tasks"
  | "projects"
  | "calendar"
  | "documents"
  | "expenses"
  | "warehouse"
  | "numbers"
  | "messages"
  | "meetings"
  | "vault"
  | "search"
  | "administration"
  | "platform"
  | "profile";
/** The object of an area, in paper and ink. The dark theme has its own picture. */
export function AreaObject({
  name,
  className = "",
}: {
  name: Area;
  className?: string;
}) {
  return (
    <span
      className={"object " + className}
      aria-hidden="true"
      style={
        {
          "--light": `url(/art/areas/${name}.webp)`,
          "--dark": `url(/art/areas/${name}-dark.webp)`,
        } as React.CSSProperties
      }
    />
  );
}
