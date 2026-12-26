import { useEffect, useId, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { DayField, IconButton, likelyDays, ProjectField } from "../form-parts";
import { Problem, Sheet, useSheetFrame } from "../sheet";
import { addDays } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  amount,
  readNumber,
  useStock,
  useWarehousePath,
  type Article,
  type ArticleDetail,
} from "./model";
import { ArticleFinder, ArticleSolid, QuantityField } from "./parts";

interface Line {
  item: Pick<Article, "id" | "name" | "shape" | "project_id" | "free" | "hand">;
  quantity: string;
}

/** Keeps pieces for a project until a day. They stay on their shelf. */
export function ReserveSheet({ id }: { id: string }) {
  const { projects, today, refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = useWarehousePath() + "/reservations";
  const form = useId();
  const first = useStock<ArticleDetail>(id ? "/articles/" + id : null).data;
  const [lines, setLines] = useState<Line[]>([]);
  const [project, setProject] = useState([...projects.keys()][0] ?? "");
  const [until, setUntil] = useState(addDays(today, 7));
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  useEffect(() => {
    if (first?.stock)
      setLines((previous) =>
        previous.length ? previous : [{ item: first.stock!, quantity: "1" }],
      );
  }, [first]);
  async function save() {
    const wrong = lines.find(({ item, quantity }) => {
      const number = readNumber(quantity);
      return !number || number > item.free;
    });
    setInvalid(
      !lines.length
        ? t("Add at least one item.")
        : wrong
          ? t("{name}: you can reserve {amount} at most.", {
              name: wrong.item.name,
              amount: amount(wrong.item.free),
            })
          : "",
    );
    if (!lines.length || wrong) return;
    const body = JSON.stringify({
      project_id: project,
      until_on: until,
      lines: lines.map(({ item, quantity }) => ({
        item_id: item.id,
        quantity: readNumber(quantity),
      })),
    });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      {
        400: msg("Choose a project and a day from today on."),
        422: msg("Fewer are left now. Check the quantities."),
      },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title={t("Set aside for a project")}
      kind={t("Reserve")}
      project={projects.get(project)}
      object="projects"
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !project}
        >
          {t("Reserve")}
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
        {projects.size ? (
          <ProjectField
            value={project}
            choices={[...projects.values()]}
            change={setProject}
          />
        ) : (
          <p>{t("To reserve something, you need a project you can see.")}</p>
        )}
        <DayField
          label={t("Until::day")}
          value={until}
          min={today}
          days={likelyDays(today).slice(1)}
          change={setUntil}
        />
        <Lines lines={lines} setLines={setLines} />
        <ArticleFinder
          label={t("Add an item")}
          without={lines.map(({ item }) => item.id)}
          choose={(item) => setLines([...lines, { item, quantity: "1" }])}
        />
        <p className="quiet">
          {t(
            "They stay on the shelf, but no one else can count on them. The day after, they become free by themselves.",
          )}
        </p>
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}

function Lines({
  lines,
  setLines,
}: {
  lines: Line[];
  setLines: (lines: Line[]) => void;
}) {
  if (!lines.length) return null;
  return (
    <ul className="stock-lines">
      {lines.map(({ item, quantity }) => (
        <li key={item.id}>
          <ArticleSolid item={item} />
          <div>
            <strong>{item.name}</strong>
            <span>
              {t("{amount} free of {total}", {
                amount: amount(item.free),
                total: amount(item.hand),
              })}
            </span>
          </div>
          <QuantityField
            label={t("Quantity of {name}", { name: item.name })}
            value={quantity}
            minimum={1}
            maximum={item.free}
            change={(value) =>
              setLines(
                lines.map((line) =>
                  line.item.id === item.id ? { item, quantity: value } : line,
                ),
              )
            }
          />
          <IconButton
            icon="close"
            label={t("Remove {name}", { name: item.name })}
            onClick={() =>
              setLines(lines.filter((line) => line.item.id !== item.id))
            }
          />
        </li>
      ))}
    </ul>
  );
}
