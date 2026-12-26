"use client";

import { useEffect, useState } from "react";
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

/** Solids with pictures from every side: twenty-four, in rows of six. */
const turning = new Set<Shape>([
  "portal",
  "sphere",
  "quarter",
  "leaf",
  "ring",
  "stairs",
  "cross",
  "cone",
]);
const sides = 24;
/**
 * The solid of a project page. It turns with the pointer, and its pictures load
 * only when a pointer arrives. Readers who avoid motion see it still.
 */
export function TurningSolid({
  project,
  stage,
}: {
  project: ProjectLook;
  /** The area that follows the pointer, which is wider than the solid. */
  stage: React.RefObject<HTMLElement | null>;
}) {
  const shape = projectShape(project);
  const picture = `/art/turns/${shape}.webp`;
  const [side, setSide] = useState<number | null>(null);
  useEffect(() => {
    const area = stage.current;
    if (
      !area ||
      !turning.has(shape) ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    let ready = false;
    let image: HTMLImageElement | undefined;
    const move = ({ clientX, pointerType }: PointerEvent) => {
      if (pointerType === "touch") return;
      if (!image) {
        image = new Image();
        image.onload = () => (ready = true);
        image.src = picture;
      }
      if (!ready) return;
      const { right, width } = area.getBoundingClientRect();
      // The solid stands on the right, so the turn starts from there.
      const turn = Math.round(((right - clientX) / width) * sides * 0.75) - 3;
      setSide(((turn % sides) + sides) % sides);
    };
    const leave = () => setSide(null);
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerleave", leave);
    return () => {
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerleave", leave);
      setSide(null);
    };
  }, [stage, shape, picture]);
  if (side === null) return <ProjectSolid project={project} large />;
  return (
    <span
      className="solid"
      aria-hidden="true"
      style={{
        backgroundImage: `url(${picture})`,
        backgroundSize: "600% 400%",
        backgroundPosition: `${(side % 6) * 20}% ${(Math.floor(side / 6) * 100) / 3}%`,
        filter: `url(#tint-${isProjectColor(project.color) ? project.color : "none"})`,
      }}
    />
  );
}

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
