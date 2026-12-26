import { useState } from "react";
import { request } from "../../model";
import { type Message, msg, t } from "../../text";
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
export const formLabels: Record<FormKind, [title: Message, action: Message]> = {
  in: [msg("Goods in"), msg("Record goods in")],
  out: [msg("Goods out"), msg("Record goods out")],
  move: [msg("Move"), msg("Move")],
  loan: [msg("Hand over"), msg("Hand over")],
  return: [msg("Return"), msg("Record the return")],
  correct: [msg("Correct"), msg("Correct the quantity")],
};
export const isFormKind = (kind: string): kind is FormKind =>
  kind in formLabels;

const entries = [
  ["other", msg("Other")],
  ["back", msg("Returned goods::reason")],
] as const;
const exits = [
  ["project", msg("Project")],
  ["person", msg("Person")],
  ["sale", msg("Sale")],
  ["broken", msg("Broken")],
  ["other", msg("Other")],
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
    note: items.length ? "" : t("free"),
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
        ? t("Type a quantity greater than zero.")
        : most !== undefined && number > most
          ? kind === "return"
            ? t("More are coming back than you handed over.")
            : t("There are {amount} here.", { amount: amount(there) })
          : !place || (kind === "move" && !target)
            ? t("Choose the location.")
            : asksPerson && !person
              ? t("Choose the person.")
              : kind === "out" && reason === "project" && !project
                ? t("Choose the project.")
                : kind === "correct" && !difference
                  ? t("The quantity is already this one.")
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
        409: msg("The quantities have changed meanwhile. Check and try again."),
        422:
          kind === "out" || kind === "loan"
            ? msg(
                "Part of it is reserved for a project. Record the goods out for that project, or release the reservation.",
              )
            : msg(
                "It can’t be recorded like this. Check location and quantity.",
              ),
      },
    );
    if (!saved) return;
    // The same movement may be needed again, and it is another one.
    receipt("");
    done(
      `${t(formLabels[kind][0])}: ${measure(number!, unit)}, ${article.name}.`,
    );
  }

  if (all && !all.length)
    return (
      <p>
        {t("First you need a location to put it in: a shelf, a room or a van.")}{" "}
        <button
          type="button"
          className="link"
          onClick={() => open("stock-place-new:")}
        >
          {t("Create a location")}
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
        label={kind === "correct" ? t("How many there are") : t("Quantity")}
        value={quantity}
        minimum={kind === "correct" ? 0 : 1}
        maximum={most}
        change={setQuantity}
      />
      <p className="stock-after" role="status">
        {kind === "correct"
          ? t(
              "The register says {measure}. The difference stays written in the history.",
              { measure: measure(there, unit) },
            )
          : leaves && kind !== "move" && number !== null && stock
            ? after < 0
              ? t("There aren’t enough: {amount} left.", {
                  amount: amount(stock.hand),
                })
              : t(
                  "After this, {amount} are left. The minimum stock is {total}.",
                  { amount: amount(after), total: amount(stock.minimum) },
                )
            : ""}
      </p>
      {kind === "in" &&
        article.orders.map((order) => (
          <p key={order.id} className="stock-hint">
            {t("{items} arriving from {supplier}.", {
              items: plural(order.quantity, t("piece"), t("pieces")),
              supplier: order.supplier,
            })}{" "}
            <button
              type="button"
              className="link"
              onClick={() => open(orderSheet(order.id))}
            >
              {t("Record the arrival of order {number}", {
                number: order.number,
              })}
            </button>
          </p>
        ))}
      {kind === "in" && (
        <ChoiceField
          label={t("Comes from")}
          value={reason}
          choices={entries.map(([id, name]) => [id, t(name)] as const)}
          change={setReason}
        />
      )}
      {kind === "out" && (
        <ChoiceField
          label={t("For")}
          value={reason}
          choices={exits.map(([id, name]) => [id, t(name)] as const)}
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
        <LineField label={t("To whom")}>
          {(id) => (
            <select
              id={id}
              className="filter"
              value={person}
              required
              onChange={({ target }) => setPerson(target.value)}
            >
              <option value="" disabled>
                {people ? t("Choose") : t("Loading…")}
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
              label={t("Due back")}
              value={due}
              min={today}
              days={[7, 30].map((count) => {
                const day = addDays(today, count);
                return [day, sentence(shortDayLabel(day))] as const;
              })}
              change={setDue}
            />
            <button type="button" className="link" onClick={() => setDue("")}>
              {t("It has no return date")}
            </button>
          </>
        ) : (
          <p>
            {t("They keep it as long as they need it.")}{" "}
            <button
              type="button"
              className="link"
              onClick={() => setDue(addDays(today, 7))}
            >
              {t("Choose a date")}
            </button>
          </p>
        ))}
      <PlaceField
        label={
          kind === "move"
            ? t("From::place")
            : leaves
              ? t("Taken from")
              : kind === "correct"
                ? t("In::place")
                : t("You put it in")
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
          label={t("To::place")}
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
            label: t("Note"),
            content: (
              <label className="field">
                {t("Note")}
                <input
                  className="input"
                  maxLength={500}
                  placeholder={
                    kind === "loan"
                      ? t("For example the serial number or the accessories")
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
