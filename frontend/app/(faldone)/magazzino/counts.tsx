import { request } from "../../model";
import { msg, t } from "../../text";
import { Solid } from "../art";
import { Problem } from "../sheet";
import { localEventDay } from "../../model";
import { dayInSentence, sentence } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  amount,
  euro,
  plural,
  shelfName,
  useRights,
  useStock,
  useWarehousePath,
  type Counts,
  type Review,
  type Shelf,
} from "./model";

export const countSheet = (id: string) => "stock-count:" + id;

/** Shelves to count, one at a time, and differences that wait for a manager. */
export function CountsSection() {
  const { data, error, retry } = useStock<Counts>("/counts", true);
  if (!data)
    return error === undefined ? (
      <p role="status" className="loading">
        {t("Loading counts…")}
      </p>
    ) : (
      <p className="problem" role="alert">
        {t("Couldn’t read the counts.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  return (
    <div className="stock-columns">
      <div>
        {data.shelves.length === 0 ? (
          <p className="quiet">
            {t(
              "Counts start from the shelves. Create at least one location first.",
            )}
          </p>
        ) : (
          <ul className="count-cards">
            {data.shelves.map((shelf) => (
              <ShelfCard key={shelf.shelf} shelf={shelf} />
            ))}
          </ul>
        )}
        <p className="quiet stock-foot">
          {t(
            "The person who counts doesn’t see the expected quantity, so it can’t influence the count. What moves most is counted every month, the rest every three. The warehouse stays open meanwhile.",
          )}
        </p>
      </div>
      {data.reviews.length > 0 && (
        <section
          className="stock-aside ask"
          aria-label={t("Differences to decide")}
        >
          {data.reviews.map((review) => (
            <ReviewCard key={review.id} review={review} />
          ))}
        </section>
      )}
    </div>
  );
}

function ShelfCard({ shelf }: { shelf: Shelf }) {
  const { open, today, zone, profile, refresh } = useWorkspace();
  const path = useWarehousePath() + "/counts";
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const { running, counted_at, counted_by, due_on } = shelf;
  async function start() {
    const body = JSON.stringify({ shelf: shelf.shelf });
    const saved = await run(
      () =>
        request<{ id: string }>(path, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 409: msg("Someone is already counting it.") },
    );
    if (!saved) return;
    receipt("");
    open(countSheet(saved.value.id));
  }
  const near = (day: string) => dayInSentence(day, today);
  const by =
    running?.by?.id === profile.account_id
      ? t("you")
      : (running?.by?.name ?? "");
  const state = running
    ? running.status === "review"
      ? t("Counted, differences to decide")
      : (running.counted
          ? plural(running.counted, t("line counted"), t("lines counted"))
          : t("Just started")) + (by && ", " + by)
    : due_on <= today
      ? counted_at
        ? t("To count")
        : t("Never counted")
      : t("Due {day}::count", { day: near(due_on) });
  const action = !running
    ? t("Count::verb")
    : running.status === "open"
      ? t("Continue")
      : t("View::verb");
  return (
    <li data-look={running ? "running" : due_on <= today ? "due" : undefined}>
      <h2>{shelfName(shelf.shelf, shelf.rack)}</h2>
      <p className="quiet">
        {plural(shelf.places, t("location"), t("locations"))},{" "}
        {plural(shelf.articles, t("item"), t("items"))}
      </p>
      <Solid shape="shelf" className="object" />
      <div>
        <strong>{sentence(state)}</strong>
        {counted_at && (
          <span className="quiet">
            {t("Last time {day}", {
              day: near(localEventDay(counted_at, zone)),
            })}
            {counted_by && ", " + counted_by}
          </span>
        )}
      </div>
      <button
        type="button"
        className={"button" + (running?.status === "open" ? " primary" : "")}
        aria-label={`${action}: ${shelfName(shelf.shelf, shelf.rack)}`}
        data-opens={running ? countSheet(running.id) : undefined}
        disabled={busy}
        onClick={() => (running ? open(countSheet(running.id)) : void start())}
      >
        {action}
      </button>
      <Problem>{problem}</Problem>
    </li>
  );
}

/** What a count found different. Only a manager can make it true. */
export function ReviewCard({ review }: { review: Review }) {
  const { refresh } = useWorkspace();
  const { manages } = useRights();
  const path = useWarehousePath() + "/counts/" + review.id;
  const { run, busy, problem } = useAction(refresh);
  const decide = (decision: "apply" | "recount") =>
    run(() =>
      request(path + "/decision", {
        method: "POST",
        body: JSON.stringify({ decision }),
      }),
    );
  const { lines, shelf, rack, by, value } = review;
  return (
    <div className="decision">
      <h2>
        {rack
          ? t("{differences} in the count of shelf {shelf}", {
              differences: plural(
                lines.length,
                t("difference"),
                t("differences"),
              ),
              shelf,
            })
          : t("{differences} in the count of {shelf}", {
              differences: plural(
                lines.length,
                t("difference"),
                t("differences"),
              ),
              shelf,
            })}
      </h2>
      {by && <p>{t("Counted by {name}.", { name: by.name })}</p>}
      <ul className="differences">
        {lines.map(({ item, place, expected, counted }) => (
          <li key={item.id + place}>
            <span>
              <strong>{item.name}</strong>
              <span>
                {t("{place}: {amount} expected, {total} counted", {
                  place,
                  amount: amount(expected),
                  total: amount(counted),
                })}
              </span>
            </span>
            <span className="stock-number">
              {counted > expected ? "+" : "−"}
              {amount(Math.abs(counted - expected))}
            </span>
          </li>
        ))}
      </ul>
      <p>
        {t("If you approve, the warehouse takes the counted quantities.")}
        {value !== null && " " + t("Value: {price}.", { price: euro(value) })}
      </p>
      {manages && (
        <div className="actions">
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void decide("apply")}
          >
            {t("Approve")}
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void decide("recount")}
          >
            {t("Ask for a recount")}
          </button>
        </div>
      )}
      <Problem>{problem}</Problem>
    </div>
  );
}
