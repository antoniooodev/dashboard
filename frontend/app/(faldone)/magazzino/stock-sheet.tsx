import { useId, useState } from "react";
import { t } from "../../text";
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
  const title = data ? data.name : t("Record a movement");
  return (
    <Sheet
      title={title}
      kind={t(label)}
      project={data && look(data)}
      object={data ? articleShape(data) : "trolley"}
      foot={
        data?.stock &&
        allowed && (
          <button form={form} className="button primary">
            {t(action)}
          </button>
        )
      }
    >
      <div>
        {!allowed ? (
          <p>{t("For this you need the permission of a warehouse manager.")}</p>
        ) : (
          <>
            {!known && (
              <div
                className="choices track"
                role="group"
                aria-label={t("What you’re doing")}
              >
                {startable.map((one) => (
                  <button
                    key={one}
                    type="button"
                    aria-pressed={kind === one}
                    onClick={() => setKind(one)}
                  >
                    {t(formLabels[one][0])}
                  </button>
                ))}
              </div>
            )}
            {!item ? (
              <ArticleFinder choose={(found) => setItem(found.id)} />
            ) : !data ? (
              <SheetStatus error={error} retry={retry} />
            ) : !data.stock ? (
              <p>{t("This item is archived and no longer moves.")}</p>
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
