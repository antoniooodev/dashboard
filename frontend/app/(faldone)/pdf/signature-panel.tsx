"use client";

import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../text";
import { Icon } from "../icons";
import { useWorkspace } from "../workspace";

/** What a person made, ready to become lines on a page. */
export type Signature =
  | {
      kind: "drawn";
      lines: {
        curves: { points: number[] }[];
        thickness: number;
        width: number;
        height: number;
      };
    }
  | { kind: "typed"; text: string; font: string }
  | { kind: "picture"; picture: ImageBitmap };

const hands = [
  '"Snell Roundhand", "Segoe Script", "Brush Script MT", cursive',
  '"Bradley Hand", "Ink Free", "Comic Sans MS", cursive',
  '"Savoye LET", "Lucida Handwriting", "Apple Chancery", cursive',
];

/** The last signature stays until the page is left, and is never stored. */
let last: Signature | null = null;

function Pad({ change }: { change: (value: Signature | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const curves = useRef<{ points: number[] }[]>([]);
  const drawing = useRef(false);
  function draw() {
    const { current: area } = canvas;
    const pen = area?.getContext("2d");
    if (!area || !pen) return;
    const { clientWidth, clientHeight } = area;
    const density = window.devicePixelRatio || 1;
    area.width = clientWidth * density;
    area.height = clientHeight * density;
    pen.scale(density, density);
    pen.lineWidth = 2.6;
    pen.lineCap = pen.lineJoin = "round";
    pen.strokeStyle = "#17181b";
    for (const { points } of curves.current) {
      pen.beginPath();
      pen.moveTo(points[0], points[1]);
      for (let at = 2; at < points.length; at += 2)
        pen.lineTo(points[at], points[at + 1]);
      pen.stroke();
    }
  }
  const point = ({ nativeEvent }: React.PointerEvent) => [
    nativeEvent.offsetX,
    nativeEvent.offsetY,
  ];
  return (
    <div className="signature-pad">
      <canvas
        ref={canvas}
        role="img"
        aria-label={t("Draw your signature here")}
        onPointerDown={(event) => {
          if (event.button) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drawing.current = true;
          curves.current.push({ points: point(event) });
        }}
        onPointerMove={(event) => {
          if (!drawing.current) return;
          curves.current.at(-1)!.points.push(...point(event));
          draw();
        }}
        onPointerUp={({ currentTarget }) => {
          drawing.current = false;
          // A single touch is not a line.
          curves.current = curves.current.filter(
            ({ points }) => points.length > 4,
          );
          change(
            curves.current.length
              ? {
                  kind: "drawn",
                  lines: {
                    curves: curves.current.map(({ points }) => ({
                      points: [...points],
                    })),
                    thickness: 2.6,
                    width: currentTarget.clientWidth,
                    height: currentTarget.clientHeight,
                  },
                }
              : null,
          );
        }}
      />
      <span aria-hidden="true">✕</span>
      <button
        type="button"
        className="button"
        onClick={() => {
          curves.current = [];
          draw();
          change(null);
        }}
      >
        {t("Start again")}
      </button>
    </div>
  );
}

function PicturePreview({ picture }: { picture: ImageBitmap }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const area = canvas.current!;
    area.width = picture.width;
    area.height = picture.height;
    area.getContext("2d")?.drawImage(picture, 0, 0);
  }, [picture]);
  return (
    <canvas ref={canvas} role="img" aria-label={t("Picture of a signature")} />
  );
}

export function SignaturePanel({
  use,
  close,
}: {
  use: (signature: Signature) => void;
  close: () => void;
}) {
  const { profile } = useWorkspace();
  const heading = useId();
  const [way, setWay] = useState<Signature["kind"]>("drawn");
  const [value, setValue] = useState<Signature | null>(null);
  const [name, setName] = useState(profile.name);
  const [font, setFont] = useState(hands[0]);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.querySelector("button")?.focus(), []);
  const made: Signature | null =
    way === "typed"
      ? name.trim()
        ? { kind: "typed", text: name.trim(), font }
        : null
      : value?.kind === way
        ? value
        : null;
  function put(signature: Signature) {
    last = signature;
    use(signature);
  }
  return (
    <section
      ref={panel}
      className="signature-panel"
      role="group"
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <h3 id={heading}>{t("Your signature")}</h3>
      <div className="choices track" role="group" aria-labelledby={heading}>
        {(
          [
            ["drawn", t("Draw")],
            ["typed", t("Type")],
            ["picture", t("Picture")],
          ] as const
        ).map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            aria-pressed={way === kind}
            onClick={() => setWay(kind)}
          >
            {label}
          </button>
        ))}
      </div>
      {way === "drawn" && <Pad change={setValue} />}
      {way === "typed" && (
        <>
          <label className="field">
            {t("Name")}
            <input
              className="input"
              value={name}
              maxLength={80}
              onChange={({ target }) => setName(target.value)}
            />
          </label>
          <div
            className="signature-hands"
            role="group"
            aria-label={t("Handwriting")}
          >
            {hands.map((hand, index) => (
              <button
                key={hand}
                type="button"
                aria-label={t("Handwriting {number}", { number: index + 1 })}
                aria-pressed={font === hand}
                style={{ fontFamily: hand }}
                onClick={() => setFont(hand)}
              >
                {name.trim() || "—"}
              </button>
            ))}
          </div>
        </>
      )}
      {way === "picture" && (
        <label className="signature-picture">
          {value?.kind === "picture" ? (
            <PicturePreview picture={value.picture} />
          ) : (
            <span>
              {t("A photo of your signature on white paper, PNG or JPG")}
            </span>
          )}
          <span className="button">
            <Icon name="upload" size={18} />
            {t("Choose the file")}
          </span>
          <input
            type="file"
            className="visually-hidden"
            accept="image/png,image/jpeg"
            onChange={async ({ target }) => {
              const file = target.files?.[0];
              target.value = "";
              if (!file) return;
              setFailed(false);
              try {
                const picture = await createImageBitmap(file);
                setValue({ kind: "picture", picture });
              } catch {
                setFailed(true);
              }
            }}
          />
        </label>
      )}
      {failed && (
        <p className="problem" role="alert">
          {t("This picture can’t be read.")}
        </p>
      )}
      <p className="quiet">
        {t(
          "It’s a simple electronic signature, without a certificate. Some documents need a qualified one.",
        )}
      </p>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={!made}
          onClick={() => made && put(made)}
        >
          {t("Put it on the page")}
        </button>
        {last && (
          <button
            type="button"
            className="button"
            onClick={() => last && put(last)}
          >
            {t("Use the last one")}
          </button>
        )}
        <button type="button" className="button" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}
