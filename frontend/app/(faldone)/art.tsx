"use client";

import { useEffect, useState } from "react";
import { isProjectColor, isShape, projectShape, type Shape } from "./shapes";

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
const levels = (color: string) =>
  [0, 2, 4].map(
    (at) => (gain * Number.parseInt(color.slice(at, at + 2), 16)) / 255,
  );
const matrix = (color: string) =>
  levels(color)
    .map((level) => `${level.toFixed(4)} ${(1 - level).toFixed(4)} 0 0 0`)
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

/** A folder of the desk, in the color of its project. */
export const FolderSolid = ({
  full,
  color = "none",
}: {
  full: boolean;
  color?: string;
}) => (
  <img
    className="solid"
    src={`/art/desk/folder${full ? "-full" : ""}.webp`}
    alt=""
    decoding="async"
    draggable={false}
    style={{ filter: `url(#tint-${isProjectColor(color) ? color : "none"})` }}
  />
);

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
  | "chats"
  | "meetings"
  | "vault"
  | "bell"
  | "search"
  | "administration"
  | "settings"
  | "people"
  | "platform"
  | "profile";
/** What an area says about the day: something waits, goes on or is settled. */
export type Tone = "red" | "orange" | "green";
/** The object of an area, in paper and ink. The dark theme has its own picture. */
export function AreaObject({
  name,
  tone,
  className = "",
}: {
  name: Area;
  /** `signals` in `scripts/art/objects.mjs` lists the colors of each area. */
  tone?: Tone;
  className?: string;
}) {
  const picture = "/art/areas/" + name + (tone ? "-" + tone : "");
  return (
    <span
      className={"object " + className}
      aria-hidden="true"
      style={
        {
          "--light": `url(${picture}.webp)`,
          "--dark": `url(${picture}-dark.webp)`,
        } as React.CSSProperties
      }
    />
  );
}

/** What stands for a section or a sheet: the object of an area, or a solid. */
export type Emblem = Area | Shape;
export const EmblemObject = ({
  name,
  large,
}: {
  name: Emblem;
  large?: boolean;
}) =>
  isShape(name) ? (
    <Solid shape={name} className="object" large={large} />
  ) : (
    <AreaObject name={name} />
  );

/** Draws a solid in paper gray on ink, for people who prefer it to a photo. */
export async function drawSolid(shape: Shape): Promise<File | null> {
  const side = 256;
  const image = new Image();
  image.src = `/art/shapes/${shape}.webp`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const brush = canvas.getContext("2d");
  if (!brush) return null;
  brush.drawImage(image, 0, 0, side, side);
  const picture = brush.getImageData(0, 0, side, side);
  const mix = levels(tints.none);
  // The same mix as the filters, which Safari does not apply to a canvas.
  for (let at = 0; at < picture.data.length; at += 4) {
    const [red, green] = picture.data.subarray(at, at + 2);
    mix.forEach((level, channel) => {
      picture.data[at + channel] = level * red + (1 - level) * green;
    });
  }
  brush.putImageData(picture, 0, 0);
  brush.globalCompositeOperation = "destination-over";
  brush.fillStyle = "#2b2d33";
  brush.fillRect(0, 0, side, side);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  return blob && new File([blob], shape + ".png", { type: "image/png" });
}
