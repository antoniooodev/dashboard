import { useId, useState } from "react";
import { Sheet, SheetStatus, useSheetFrame } from "../sheet";
import {
  articleShape,
  useLook,
  useRights,
  useStock,
  type ArticleDetail,
} from "./model";
import {
  formLabels,
  isFormKind,
  MovementForm,
  type FormKind,
} from "./movement-form";
import { ArticleFinder } from "./parts";

const startable = ["out", "in", "move", "loan"] as const;

/** Records one movement, of an article that is known or still to be found. */
export function StockSheet({ id }: { id: string }) {
  const [wanted, known = "", from = ""] = id.split("/");
  const [kind, setKind] = useState<FormKind>(
    isFormKind(wanted) ? wanted : "out",
  );
  const [item, setItem] = useState(known);
  const { moves, manages } = useRights();
  const { close } = useSheetFrame();
  const look = useLook();
  const form = useId();
  const { data, error, retry } = useStock<ArticleDetail>(
    item ? "/articles/" + item : null,
  );
  const [label, action] = formLabels[kind];
  const allowed = kind === "correct" ? manages : moves;
  const title = data ? data.name : "Registra un movimento";
  return (
    <Sheet
      title={title}
      kind={label}
      project={data && look(data)}
      object={data ? articleShape(data) : "trolley"}
      foot={
        data?.stock &&
        allowed && (
          <button form={form} className="button primary">
            {action}
          </button>
        )
      }
    >
      <div>
        {!allowed ? (
          <p>Per questo serve il permesso di chi gestisce il magazzino.</p>
        ) : (
          <>
            {!known && (
              <div
                className="choices track"
                role="group"
                aria-label="Che cosa fai"
              >
                {startable.map((one) => (
                  <button
                    key={one}
                    type="button"
                    aria-pressed={kind === one}
                    onClick={() => setKind(one)}
                  >
                    {formLabels[one][0]}
                  </button>
                ))}
              </div>
            )}
            {!item ? (
              <ArticleFinder choose={(found) => setItem(found.id)} />
            ) : !data ? (
              <SheetStatus error={error} retry={retry} />
            ) : !data.stock ? (
              <p>Questo articolo è in archivio e non si muove più.</p>
            ) : (
              <MovementForm
                key={kind + item}
                form={form}
                kind={kind}
                article={data}
                from={from}
                done={close}
              />
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
