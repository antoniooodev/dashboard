import { useState } from "react";
import { lowered, msg, t } from "../../text";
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
  "": msg("All::movements"),
  in: msg("Goods in::many"),
  out: msg("Goods out::many"),
  moves: msg("Moves"),
  loans: msg("Loans"),
  corrections: msg("Corrections"),
} as const;
export type MovementGroup = keyof typeof movementGroups;
const periods = [
  ["7", msg("Last 7 days")],
  ["30", msg("Last 30 days")],
  ["365", msg("Last year")],
  ["", msg("All time")],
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
        409: msg(
          "It can’t be undone: it’s already undone, or the pieces are no longer there.",
        ),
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
        label={t("Undo the movement")}
        effect={t(
          "An opposite movement is recorded. Both stay in the register.",
        )}
        action={t("Record the opposite")}
        cancelLabel={t("Leave it")}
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
    t("Show earlier ones"),
  );
  const reversible = useReversible();
  const reversal = useReversal();
  return (
    <>
      <div className="filters">
        <div className="choices track" role="group" aria-label={t("Movements")}>
          {(Object.keys(movementGroups) as MovementGroup[]).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={filters.kind === kind}
              onClick={() => apply({ kind })}
            >
              {t(movementGroups[kind])}
            </button>
          ))}
        </div>
        <span className="actions push">
          {people && (
            <select
              className="filter"
              aria-label={t("Person")}
              value={filters.person}
              onChange={({ target }) => apply({ person: target.value })}
            >
              <option value="">{t("Everyone")}</option>
              {people.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <select
            className="filter"
            aria-label={t("Period")}
            value={filters.days}
            onChange={({ target }) => apply({ days: target.value })}
          >
            {periods.map(([days, label]) => (
              <option key={days} value={days}>
                {t(label)}
              </option>
            ))}
          </select>
        </span>
      </div>
      {!data ? (
        error === undefined ? (
          <p role="status" className="loading">
            {t("Loading movements…")}
          </p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t read the movements.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )
      ) : items.length === 0 ? (
        <p className="quiet">{t("No movements with these filters.")}</p>
      ) : (
        <section aria-label={t("Register")}>
          <div className="movement-heads" aria-hidden="true">
            <span />
            <span>{t("Item")}</span>
            <span>{t("Movement")}</span>
            <span>{t("Location")}</span>
            <span>{t("For")}</span>
            <span>{t("Who and when")}</span>
            <span>{t("Quantity")}</span>
            <span />
          </div>
          {[
            ...Map.groupBy(items, ({ occurred_at }) =>
              localEventDay(occurred_at, zone),
            ),
          ].map(([day, moved]) => (
            <section key={day} className="movement-day">
              <h3>{nearDayLabel(day, today)}</h3>
              <ul className="movements">
                {moved.map((movement) => {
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
                      <span className="movement-kind" data-kind={movement.kind}>
                        {t(kindLabels[movement.kind])}
                        {movement.reversed && ", " + t("undone")}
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
                            ? t("You")
                            : (movement.actor?.name ?? t("Former member"))}
                        </span>
                        <time dateTime={movement.occurred_at}>
                          {timeLabel(movement.occurred_at, zone)}
                        </time>
                      </span>
                      <span className="stock-number">{change(movement)}</span>
                      {reversible(movement) ? (
                        <IconButton
                          icon="undo"
                          label={t("Undo {kind} of {article}", {
                            kind: lowered(t(kindLabels[movement.kind])),
                            article: movement.item.name,
                          })}
                          onClick={() => reversal.setAsked(movement.id)}
                        />
                      ) : (
                        <span className="movement-end" />
                      )}
                      {reversal.asked === movement.id && (
                        <ReversalQuestion
                          movement={movement}
                          reversal={reversal}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {pager}
          <p className="quiet stock-foot">
            {t(
              "Movements stay forever. To fix a mistake, record the opposite one: both remain visible.",
            )}
          </p>
        </section>
      )}
    </>
  );
}
/** The same filters as a file. */
export const useMovementFile = (filters: MovementFilters) =>
  `/api/v1/${useWarehousePath()}/movements.csv?${parameters(filters)}`;
