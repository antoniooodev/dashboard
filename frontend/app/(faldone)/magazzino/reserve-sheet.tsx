import { useEffect, useId, useState } from "react";
import { request } from "../../model";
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
        ? "Aggiungi almeno un articolo."
        : wrong
          ? `${wrong.item.name}: puoi impegnarne al massimo ${amount(wrong.item.free)}.`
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
        400: "Scegli un progetto e un giorno da oggi in poi.",
        422: "Nel frattempo ne sono rimasti meno. Controlla le quantità.",
      },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title="Tieni da parte per un progetto"
      kind="Impegna"
      project={projects.get(project)}
      object="projects"
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !project}
        >
          Impegna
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
          <p>Per impegnare qualcosa serve un progetto che puoi vedere.</p>
        )}
        <DayField
          label="Fino al"
          value={until}
          min={today}
          days={likelyDays(today).slice(1)}
          change={setUntil}
        />
        <Lines lines={lines} setLines={setLines} />
        <ArticleFinder
          label="Aggiungi un articolo"
          without={lines.map(({ item }) => item.id)}
          choose={(item) => setLines([...lines, { item, quantity: "1" }])}
        />
        <p className="quiet">
          Restano sullo scaffale, ma nessun altro può contarci. Il giorno dopo
          tornano liberi da soli.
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
              {amount(item.free)} liberi su {amount(item.hand)}
            </span>
          </div>
          <QuantityField
            label={"Quantità di " + item.name}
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
            label={"Togli " + item.name}
            onClick={() =>
              setLines(lines.filter((line) => line.item.id !== item.id))
            }
          />
        </li>
      ))}
    </ul>
  );
}
