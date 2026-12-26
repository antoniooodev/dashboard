import { useState } from "react";
import { Confirm } from "../amministrazione/parts";
import { IconButton } from "../form-parts";
import { usePages } from "../pages";
import { request, localEventDay } from "../../model";
import { Problem } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import type { PersonSummary } from "../person";
import {
  articleSheet,
  change,
  kindLabels,
  motive,
  movementPlace,
  useRights,
  useStock,
  useWarehousePath,
  type Movement,
} from "./model";
import { ArticleSolid } from "./parts";

export const movementGroups = {
  "": "Tutti",
  in: "Entrate",
  out: "Uscite",
  moves: "Spostamenti",
  loans: "Prestiti",
  corrections: "Correzioni",
} as const;
export type MovementGroup = keyof typeof movementGroups;
const periods = [
  ["7", "Ultimi 7 giorni"],
  ["30", "Ultimi 30 giorni"],
  ["365", "Ultimo anno"],
  ["", "Da sempre"],
] as const;

export interface MovementFilters {
  kind: MovementGroup;
  person: string;
  days: string;
}
const parameters = ({ kind, person, days }: MovementFilters) =>
  new URLSearchParams({
    ...(kind && { kind }),
    ...(person && { person }),
    ...(days && { days }),
  });

/** Undoes a movement with its opposite. Both stay in the register. */
export function useReversal() {
  const { refresh } = useWorkspace();
  const path = useWarehousePath();
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const [asked, setAsked] = useState("");
  async function reverse({ id }: Movement) {
    const saved = await run(
      () =>
        request(`${path}/movements/${id}/reverse`, {
          method: "POST",
          headers: receipt(id),
        }),
      {
        409: "Non si può annullare: è già annullato, oppure i pezzi non sono più lì.",
      },
    );
    if (saved) setAsked("");
  }
  return { asked, setAsked, reverse, busy, problem };
}
export function useReversible() {
  const { manages, moves } = useRights();
  return ({ kind, own, reversed, reverses }: Movement) =>
    !reversed &&
    !reverses &&
    kind !== "loan" &&
    kind !== "return" &&
    (manages || (moves && own && kind !== "correct"));
}

export function ReversalQuestion({
  movement,
  reversal: { setAsked, reverse, busy, problem },
}: {
  movement: Movement;
  reversal: ReturnType<typeof useReversal>;
}) {
  return (
    <>
      <Confirm
        label="Annulla il movimento"
        effect="Registro un movimento contrario. Nel registro restano tutti e due."
        action="Registra il contrario"
        cancelLabel="Lascia così"
        busy={busy}
        confirm={() => void reverse(movement)}
        cancel={() => setAsked("")}
      />
      <Problem>{problem}</Problem>
    </>
  );
}

export function Movements({
  filters,
  apply,
}: {
  filters: MovementFilters;
  apply: (change: Partial<MovementFilters>) => void;
}) {
  const { open, zone, today } = useWorkspace();
  const { moves } = useRights();
  const path = useWarehousePath() + "/movements";
  const people = useStock<{ people: PersonSummary[] }>(moves ? "/people" : null)
    .data?.people;
  const chosen = parameters(filters).toString();
  const { data, items, error, retry, pager } = usePages(
    chosen ? path + "?" + chosen : path,
    (page: { items: Movement[]; next: string | null }) => page.items,
    "before",
    "Mostra i precedenti",
  );
  const reversible = useReversible();
  const reversal = useReversal();
  return (
    <>
      <div className="filters">
        <div className="choices track" role="group" aria-label="Movimenti">
          {(Object.keys(movementGroups) as MovementGroup[]).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={filters.kind === kind}
              onClick={() => apply({ kind })}
            >
              {movementGroups[kind]}
            </button>
          ))}
        </div>
        <span className="actions push">
          {people && (
            <select
              className="filter"
              aria-label="Persona"
              value={filters.person}
              onChange={({ target }) => apply({ person: target.value })}
            >
              <option value="">Tutte le persone</option>
              {people.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <select
            className="filter"
            aria-label="Periodo"
            value={filters.days}
            onChange={({ target }) => apply({ days: target.value })}
          >
            {periods.map(([days, label]) => (
              <option key={days} value={days}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </div>
      {!data ? (
        error === undefined ? (
          <p role="status">Carico i movimenti…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a leggere i movimenti.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )
      ) : items.length === 0 ? (
        <p className="quiet">Nessun movimento con questi filtri.</p>
      ) : (
        <section aria-label="Registro">
          <div className="movement-heads" aria-hidden="true">
            <span />
            <span>Articolo</span>
            <span>Movimento</span>
            <span>Posto</span>
            <span>Per</span>
            <span>Chi e quando</span>
            <span>Quantità</span>
            <span />
          </div>
          <ul className="movements">
            {items.map((movement) => {
              const day = localEventDay(movement.occurred_at, zone);
              const when = `${nearDayLabel(day, today)}, ${timeLabel(movement.occurred_at, zone)}`;
              return (
                <li
                  key={movement.id}
                  data-reversed={movement.reversed || undefined}
                >
                  <ArticleSolid item={movement.item} />
                  <button
                    type="button"
                    className="movement-name"
                    data-opens={articleSheet(movement.item.id, "storia")}
                    onClick={() =>
                      open(articleSheet(movement.item.id, "storia"))
                    }
                  >
                    <strong>{movement.item.name}</strong>
                  </button>
                  <span className="movement-kind">
                    {kindLabels[movement.kind]}
                    {movement.reversed && ", annullato"}
                  </span>
                  <span className="movement-place">
                    {movementPlace(movement)}
                  </span>
                  <span className="movement-why">
                    {motive(movement)}
                    {movement.note && <small>{movement.note}</small>}
                  </span>
                  <span className="movement-who">
                    <span>
                      {movement.own
                        ? "Tu"
                        : (movement.actor?.name ?? "Ex membro")}
                    </span>
                    <time dateTime={movement.occurred_at}>{when}</time>
                  </span>
                  <span className="stock-number">{change(movement)}</span>
                  {reversible(movement) ? (
                    <IconButton
                      icon="undo"
                      label={`Annulla ${kindLabels[movement.kind].toLowerCase()} di ${movement.item.name}`}
                      onClick={() => reversal.setAsked(movement.id)}
                    />
                  ) : (
                    <span className="movement-end" />
                  )}
                  {reversal.asked === movement.id && (
                    <ReversalQuestion movement={movement} reversal={reversal} />
                  )}
                </li>
              );
            })}
          </ul>
          {pager}
          <p className="quiet stock-foot">
            I movimenti restano per sempre. Per rimediare a un errore se ne
            registra uno contrario, e si vedono tutti e due.
          </p>
        </section>
      )}
    </>
  );
}
/** The same filters as a file. */
export const useMovementFile = (filters: MovementFilters) =>
  `/api/v1/${useWarehousePath()}/movements.csv?${parameters(filters)}`;
