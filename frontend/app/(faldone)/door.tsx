"use client";

import { useRef, useState } from "react";
import { t } from "../text";
import { AreaObject, Solid } from "./art";
import { LanguageChoice } from "./language-choice";
import { Problem } from "./sheet";

export const invitationSecret = /^[0-9a-f]{64}$/;

const orbits = [
  ["calendar", "messages", "documents"],
  ["tasks", "vault", "numbers", "meetings"],
] as const;

/**
 * The pages before the workspace: the words on one side and, on the other, the
 * areas of the application around what brought the person here.
 */
export function Door({
  scene,
  language = true,
  secret,
  children,
}: {
  /** Stands in the middle of the areas. It repeats the words, so it is decorative. */
  scene: React.ReactNode;
  /** A page that only passes by offers no choice. */
  language?: boolean;
  /** The secret of the link, which a new language must not lose. */
  secret?: string | null;
  children: React.ReactNode;
}) {
  const stage = useRef<HTMLDivElement>(null);
  return (
    <main
      className="door"
      onPointerMove={({ clientX, clientY }) => {
        stage.current?.style.setProperty(
          "--x",
          String((clientX / innerWidth) * 2 - 1),
        );
        stage.current?.style.setProperty(
          "--y",
          String((clientY / innerHeight) * 2 - 1),
        );
      }}
    >
      <div className="door-side">
        <div className="door-top">
          <p className="door-name">Forma</p>
          {language && <LanguageChoice secret={secret} />}
        </div>
        <div className="door-words">{children}</div>
      </div>
      <div className="door-stage" aria-hidden="true" ref={stage}>
        {orbits.map((areas, ring) => (
          <div className="door-orbit" key={ring}>
            {areas.map((name, place) => (
              <span
                key={name}
                style={
                  {
                    "--turn": `${(place * 360) / areas.length + ring * 40}deg`,
                  } as React.CSSProperties
                }
              >
                <AreaObject name={name} />
              </span>
            ))}
          </div>
        ))}
        <div className="door-scene">{scene}</div>
      </div>
    </main>
  );
}

export const MarkScene = () => (
  <img src="/art/mark.webp" alt="" width={1200} height={1200} />
);
export const SolidScene = ({
  shape,
}: {
  shape: React.ComponentProps<typeof Solid>["shape"];
}) => <Solid shape={shape} large />;

/** Reads a pasted link, or only the secret that it ends with. */
const secretOf = (text: string) =>
  invitationSecret.exec(text.trim().split("#").at(-1) ?? "")?.[0];

/** For people who hold a link but opened the application by themselves. */
export function InvitationField() {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  if (!open)
    return (
      <button
        type="button"
        className="button large"
        onClick={() => setOpen(true)}
      >
        {t("I have an invitation")}
      </button>
    );
  return (
    <form
      className="with-button door-invitation"
      onSubmit={(event) => {
        event.preventDefault();
        const link = new FormData(event.currentTarget).get("link");
        const secret = secretOf(String(link));
        if (secret) location.assign("/invito#" + secret);
        else
          setProblem(
            t(
              "This isn’t a whole invitation link. Copy it again from the message you received.",
            ),
          );
      }}
    >
      <label className="field">
        {t("Invitation link")}
        <input
          className="input"
          name="link"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder={t("Paste it here")}
          onChange={() => setProblem("")}
        />
      </label>
      <button className="button primary">{t("Open::invitation")}</button>
      <Problem>{problem}</Problem>
    </form>
  );
}
