import { useState } from "react";
import { request } from "../../model";
import { ChoiceField, DayField, Parts, ProjectField } from "../form-parts";
import type { PersonSummary } from "../person";
import { Problem } from "../sheet";
import { addDays, sentence, shortDayLabel } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  amount,
  measure,
  plural,
  readNumber,
  typed,
  useStock,
  useWarehousePath,
  type ArticleDetail,
} from "./model";
import { orderSheet } from "./orders";
import { LineField, PlaceField, QuantityField, usePlaces } from "./parts";

export type FormKind = "in" | "out" | "move" | "loan" | "return" | "correct";
export const formLabels: Record<FormKind, [title: string, action: string]> = {
  in: ["Entrata", "Registra l’entrata"],
  out: ["Uscita", "Registra l’uscita"],
  move: ["Sposta", "Sposta"],
  loan: ["Consegna", "Consegna"],
  return: ["Rientro", "Registra il rientro"],
  correct: ["Correggi", "Correggi la quantità"],
};
export const isFormKind = (kind: string): kind is FormKind =>
  kind in formLabels;

const entries = [
  ["other", "Altro"],
  ["back", "Un reso"],
] as const;
const exits = [
  ["project", "Progetto"],
  ["person", "Persona"],
  ["sale", "Vendita"],
  ["broken", "Rotto"],
  ["other", "Altro"],
] as const;
type Reason = (typeof entries | typeof exits)[number][0];

/** The fields of one movement. The button that sends them names this form. */
export function MovementForm({
  form,
  kind,
  article,
  from = "",
  done,
}: {
  form: string;
  kind: FormKind;
  article: ArticleDetail;
  /** The place it starts from or goes to, or the loan that comes back. */
  from?: string;
  /** Says what was recorded. */
  done: (message: string) => void;
}) {
  const { projects, today, refresh, open } = useWorkspace();
  const path = useWarehousePath() + "/movements";
  const { stock, unit, places: kept } = article;
  const loan = article.loans.find(({ id }) => id === from);
  const known = kept.find(({ id }) => id === from);
  const leaves = kind === "out" || kind === "loan" || kind === "move";
  const start = known ?? kept[0];
  const [quantity, setQuantity] = useState(
    typed(
      kind === "return"
        ? (loan?.quantity ?? 1)
        : kind === "move" || kind === "correct"
          ? (start?.quantity ?? 1)
          : 1,
    ),
  );
  const [place, setPlace] = useState(
    leaves || kind === "correct"
      ? (start?.id ?? "")
      : loan
        ? (article.place_id ?? kept[0]?.id ?? "")
        : from || (article.place_id ?? kept[0]?.id ?? ""),
  );
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState<Reason>(
    kind === "out" ? "project" : "other",
  );
  const [project, setProject] = useState(
    article.project_id ?? [...projects.keys()][0] ?? "",
  );
  const [person, setPerson] = useState("");
  const [due, setDue] = useState(addDays(today, 7));
  const [note, setNote] = useState("");
  const [parts, setParts] = useState<ReadonlySet<"note">>(new Set());
  const [invalid, setInvalid] = useState("");
  const { run, problem } = useAction(refresh);
  const receipt = useReceipt();
  const all = usePlaces().data?.places;
  const asksPerson = kind === "loan" || (kind === "out" && reason === "person");
  const people = useStock<{ people: PersonSummary[] }>(
    asksPerson ? "/people" : null,
  ).data?.people;

  const number = readNumber(quantity);
  const there = kept.find(({ id }) => id === place)?.quantity ?? 0;
  const most = kind === "return" ? loan?.quantity : leaves ? there : undefined;
  const everywhere = (all ?? []).map(({ id, code, items }) => ({
    id,
    code,
    note: items.length ? "" : "libero",
  }));
  const stocked = kept.map(({ id, code, quantity: held }) => ({
    id,
    code,
    note: measure(held, unit),
  }));

  async function save() {
    const difference = (number ?? 0) - there;
    const wrong =
      number === null || (number <= 0 && kind !== "correct")
        ? "Scrivi una quantità maggiore di zero."
        : most !== undefined && number > most
          ? kind === "return"
            ? "Ne rientrano più di quanti ne hai consegnati."
            : `Qui ce ne sono ${amount(there)}.`
          : !place || (kind === "move" && !target)
            ? "Scegli il posto."
            : asksPerson && !person
              ? "Scegli la persona."
              : kind === "out" && reason === "project" && !project
                ? "Scegli il progetto."
                : kind === "correct" && !difference
                  ? "La quantità è già questa."
                  : "";
    setInvalid(wrong);
    if (wrong) return;
    const enters = kind === "in" || kind === "return";
    const body = JSON.stringify({
      item_id: article.id,
      kind,
      quantity: kind === "correct" ? Math.abs(difference) : number,
      from_place:
        leaves || (kind === "correct" && difference < 0) ? place : null,
      to_place:
        kind === "move"
          ? target
          : enters || (kind === "correct" && difference > 0)
            ? place
            : null,
      person_id: asksPerson ? person : null,
      project_id: kind === "out" && reason === "project" ? project : null,
      loan_id: loan?.id ?? null,
      reason: kind === "in" || kind === "out" ? reason : "other",
      note: note.trim(),
      due_on: kind === "loan" && due ? due : null,
    });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      {
        409: "Nel frattempo le quantità sono cambiate. Controlla e riprova.",
        422:
          kind === "out" || kind === "loan"
            ? "Una parte è impegnata per un progetto. Registra l’uscita su quel progetto, oppure libera l’impegno."
            : "Non si può registrare così. Controlla posto e quantità.",
      },
    );
    if (!saved) return;
    // The same movement may be needed again, and it is another one.
    receipt("");
    done(`${formLabels[kind][0]}: ${measure(number!, unit)}, ${article.name}.`);
  }

  if (all && !all.length)
    return (
      <p>
        Prima serve un posto dove metterlo: uno scaffale, una stanza o un
        furgone.{" "}
        <button
          type="button"
          className="link"
          onClick={() => open("stock-place-new:")}
        >
          Crea un posto
        </button>
      </p>
    );
  const after = (stock?.hand ?? 0) - (number ?? 0);
  return (
    <form
      id={form}
      className="movement-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <QuantityField
        large
        first
        label={kind === "correct" ? "Quanti ce ne sono" : "Quantità"}
        value={quantity}
        minimum={kind === "correct" ? 0 : 1}
        maximum={most}
        change={setQuantity}
      />
      <p className="stock-after" role="status">
        {kind === "correct"
          ? `Il registro dice ${measure(there, unit)}. La differenza resta scritta nella storia.`
          : leaves && kind !== "move" && number !== null && stock
            ? after < 0
              ? `Non ce ne sono abbastanza: ne restano ${amount(stock.hand)}.`
              : `Dopo ne restano ${amount(after)}. La scorta minima è ${amount(stock.minimum)}.`
            : ""}
      </p>
      {kind === "in" &&
        article.orders.map((order) => (
          <p key={order.id} className="stock-hint">
            {plural(order.quantity, "pezzo", "pezzi")} in arrivo da{" "}
            {order.supplier}.{" "}
            <button
              type="button"
              className="link"
              onClick={() => open(orderSheet(order.id))}
            >
              Registra l’arrivo dell’ordine {order.number}
            </button>
          </p>
        ))}
      {kind === "in" && (
        <ChoiceField
          label="Arriva da"
          value={reason}
          choices={entries}
          change={setReason}
        />
      )}
      {kind === "out" && (
        <ChoiceField
          label="Per"
          value={reason}
          choices={exits}
          change={setReason}
        />
      )}
      {kind === "out" && reason === "project" && (
        <ProjectField
          value={project}
          choices={[...projects.values()]}
          change={setProject}
        />
      )}
      {asksPerson && (
        <LineField label="A chi">
          {(id) => (
            <select
              id={id}
              className="filter"
              value={person}
              required
              onChange={({ target }) => setPerson(target.value)}
            >
              <option value="" disabled>
                {people ? "Scegli" : "Carico…"}
              </option>
              {people?.map(({ id: one, name }) => (
                <option key={one} value={one}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </LineField>
      )}
      {kind === "loan" &&
        (due ? (
          <>
            <DayField
              label="Rientra"
              value={due}
              min={today}
              days={[7, 30].map((count) => {
                const day = addDays(today, count);
                return [day, sentence(shortDayLabel(day))] as const;
              })}
              change={setDue}
            />
            <button type="button" className="link" onClick={() => setDue("")}>
              Non ha una data di rientro
            </button>
          </>
        ) : (
          <p>
            Lo tiene finché serve.{" "}
            <button
              type="button"
              className="link"
              onClick={() => setDue(addDays(today, 7))}
            >
              Scegli una data
            </button>
          </p>
        ))}
      <PlaceField
        label={
          kind === "move"
            ? "Da"
            : leaves
              ? "Preso da"
              : kind === "correct"
                ? "In"
                : "Lo metti in"
        }
        value={place}
        places={leaves || kind === "correct" ? stocked : everywhere}
        change={(next) => {
          setPlace(next);
          const held = kept.find(({ id }) => id === next);
          if (held && (kind === "move" || kind === "correct"))
            setQuantity(typed(held.quantity));
        }}
      />
      {kind === "move" && (
        <PlaceField
          label="A"
          value={target}
          places={everywhere.filter(({ id }) => id !== place)}
          change={setTarget}
        />
      )}
      <Parts
        open={parts}
        toggle={(id) => {
          const next = new Set(parts);
          if (!next.delete(id)) next.add(id);
          else setNote("");
          setParts(next);
        }}
        parts={[
          {
            id: "note",
            label: "Nota",
            content: (
              <label className="field">
                Nota
                <input
                  className="input"
                  maxLength={500}
                  placeholder={
                    kind === "loan"
                      ? "Per esempio il numero di serie o gli accessori"
                      : undefined
                  }
                  value={note}
                  onChange={({ target }) => setNote(target.value)}
                />
              </label>
            ),
          },
        ]}
      />
      <Problem>{invalid || problem}</Problem>
    </form>
  );
}
