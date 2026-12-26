import { useId, useState } from "react";
import { request } from "../../model";
import { squarePhoto } from "../../photo-receipt";
import { msg, t } from "../../text";
import { drawSolid } from "../art";
import { ShapeField } from "../shape-picker";
import type { Shape } from "../shapes";
import { Problem, Sheet } from "../sheet";
import { useAction, useWorkspace } from "../workspace";

/** A solid instead of a photo. It is stored and shown exactly like one. */
export function FigureSheet() {
  const { refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const [shape, setShape] = useState<Shape | null>(null);
  const [done, setDone] = useState(false);
  const form = useId();
  async function save() {
    if (!shape) return;
    setDone(false);
    const saved = await run(
      async () => {
        const drawn = await drawSolid(shape);
        const png = drawn && (await squarePhoto(drawn));
        if (!png) throw new Error("Cannot draw the figure.");
        const { version } = await request<{ version: number }>("me/card");
        return request("me/photo", {
          method: "PUT",
          body: JSON.stringify({ png, version }),
        });
      },
      {
        409: msg("The profile has changed elsewhere meanwhile. Try again."),
        503: msg(
          "The antivirus check isn’t active, so the photo can’t be changed for now.",
        ),
      },
    );
    if (saved) setDone(true);
  }
  return (
    <Sheet
      title={t("Your figure")}
      kind={t("Profile")}
      object={shape ?? "profile"}
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !shape}
        >
          {t("Use this figure")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className="quiet">
          {t(
            "It takes the place of the photo. It stays light, because color marks the projects.",
          )}
        </p>
        <section className="look" aria-label={t("Shape")}>
          <ShapeField
            value={shape}
            change={(next) => {
              setDone(false);
              setShape(next);
            }}
          />
        </section>
        <Problem>{problem}</Problem>
        <div role="status">{done && <p>{t("It’s now your figure.")}</p>}</div>
      </form>
    </Sheet>
  );
}
