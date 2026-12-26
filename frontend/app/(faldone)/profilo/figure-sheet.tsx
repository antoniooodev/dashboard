import { useId, useState } from "react";
import { request } from "../../model";
import { squarePhoto } from "../../photo-receipt";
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
        409: "Nel frattempo il profilo è cambiato da un’altra parte. Riprova.",
        503: "Il controllo antivirus non è attivo, quindi per ora la foto non si può cambiare.",
      },
    );
    if (saved) setDone(true);
  }
  return (
    <Sheet
      title="La tua figura"
      kind="Profilo"
      object={shape ?? "profile"}
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !shape}
        >
          Usa questa figura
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
          Prende il posto della foto. Resta chiara, perché il colore indica i
          progetti.
        </p>
        <section className="look" aria-label="Forma">
          <ShapeField
            value={shape}
            change={(next) => {
              setDone(false);
              setShape(next);
            }}
          />
        </section>
        <Problem>{problem}</Problem>
        <div role="status">{done && <p>Ora è la tua figura.</p>}</div>
      </form>
    </Sheet>
  );
}
