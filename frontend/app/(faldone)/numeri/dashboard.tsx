import { useState } from "react";
import { ApiError, request } from "../../model";
import { t } from "../../text";
import { Icon } from "../icons";
import { ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";
import {
  availableCards,
  cardNames,
  LoadCard,
  PeopleCard,
  ProgressCard,
  SpaceCard,
  SpendingCard,
  StatesCard,
  StockCard,
  TimeCard,
} from "./cards";
import { type Card, placeCard, readCards } from "./figures";
import { ActivityReport, type Scope } from "./report";

/** Where each card leads. */
const addresses: Partial<Record<Card, [string, Record<string, string>?]>> = {
  states: ["attivita", { view: "states" }],
  load: ["attivita"],
  progress: ["progetti"],
  spending: ["spese"],
  time: ["agenda"],
  space: ["documenti", { place: "space" }],
  stock: ["magazzino"],
  people: ["amministrazione", { section: "people" }],
};

/** The order of the cards, kept with the workspace for the next visit. */
export function useCards() {
  const { id, overview, refresh } = useWorkspace();
  const { layout } = overview;
  const [draft, setDraft] = useState<Card[]>();
  const [failed, setFailed] = useState(false);
  const available = availableCards(overview);
  const kept = draft ?? readCards(layout.widgets, layout.revision);
  async function save() {
    if (!draft) return true;
    setFailed(false);
    const put = (revision: number) =>
      request(`workspaces/${id}/overview/layout`, {
        method: "PUT",
        body: JSON.stringify({ widgets: draft, revision }),
      });
    try {
      await put(layout.revision);
    } catch (reason) {
      if (!(reason instanceof ApiError && reason.status === 409)) {
        setFailed(true);
        return false;
      }
      // Another window changed the order. The one just chosen wins.
      try {
        const now = await request<{ layout: { revision: number } }>(
          `workspaces/${id}/overview`,
        );
        await put(now.layout.revision);
      } catch {
        setFailed(true);
        return false;
      }
    }
    refresh();
    return true;
  }
  return {
    shown: kept.filter((card) => available.includes(card)),
    hidden: available.filter((card) => !kept.includes(card)),
    // Cards that are closed now keep their place for when they open again.
    place: (card: Card, before?: Card) =>
      setDraft(
        placeCard(
          kept,
          card,
          before ? kept.indexOf(before) : Number.MAX_SAFE_INTEGER,
        ),
      ),
    hide: (card: Card) => setDraft(kept.filter((name) => name !== card)),
    save,
    failed,
  };
}
type Cards = ReturnType<typeof useCards>;

export function CardGrid({
  cards,
  arranging,
  everyone,
  scope,
  change,
}: {
  cards: Cards;
  arranging: boolean;
  everyone: boolean;
  scope: Scope;
  change: (next: Partial<Scope>) => void;
}) {
  const { id } = useWorkspace();
  const { shown, hidden, place, hide } = cards;
  const [held, setHeld] = useState<Card>();
  const content = (card: Card) => {
    switch (card) {
      case "states":
        return <StatesCard everyone={everyone} />;
      case "load":
        return <LoadCard everyone={everyone} />;
      case "progress":
        return <ProgressCard everyone={everyone} />;
      case "rhythm":
        return <ActivityReport {...{ scope, change }} />;
      case "spending":
        return <SpendingCard />;
      case "time":
        return <TimeCard />;
      case "space":
        return <SpaceCard />;
      case "stock":
        return <StockCard />;
      case "people":
        return <PeopleCard />;
    }
  };
  /** Next to the previous or the following card, also after the last one. */
  const step = (card: Card, by: number) => {
    const at = shown.indexOf(card);
    if (by < 0) place(card, shown[at - 1]);
    else {
      const after = shown[at + 1];
      // The following card takes the place of this one.
      if (after) place(after, card);
    }
  };
  return (
    <>
      {cards.failed && (
        <p role="alert" className="problem">
          {t("Couldn’t save the order. Try again.")}
        </p>
      )}
      <ul className="cards" data-arranging={arranging || undefined}>
        {shown.map((card, index) => {
          const name = t(cardNames[card]);
          const address = addresses[card];
          return (
            <li
              key={card}
              data-card={card}
              data-held={held === card || undefined}
              draggable={arranging}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                setHeld(card);
              }}
              onDragEnd={() => setHeld(undefined)}
              onDragOver={(event) => {
                if (!held) return;
                event.preventDefault();
                if (held === card) return;
                if (shown.indexOf(held) < index) {
                  const after = shown[index + 1];
                  if (after !== held) place(held, after);
                } else place(held, card);
              }}
              onDrop={(event) => event.preventDefault()}
            >
              <section aria-label={name}>
                <header>
                  <h2>{name}</h2>
                  {arranging ? (
                    <span className="card-tools">
                      <button
                        type="button"
                        className="square"
                        disabled={index === 0}
                        aria-label={t("Move “{name}” earlier", { name })}
                        onClick={() => step(card, -1)}
                      >
                        <Icon name="back" />
                      </button>
                      <button
                        type="button"
                        className="square"
                        disabled={index === shown.length - 1}
                        aria-label={t("Move “{name}” later", { name })}
                        onClick={() => step(card, 1)}
                      >
                        <Icon name="forward" />
                      </button>
                      <button
                        type="button"
                        className="square"
                        aria-label={t("Hide “{name}”", { name })}
                        onClick={() => hide(card)}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  ) : (
                    address && (
                      <ScreenLink
                        className="square card-link"
                        aria-label={t("Open::card") + ": " + name}
                        href={`/${address[0]}?${new URLSearchParams({ w: id, ...address[1] })}`}
                      >
                        <Icon name="expand" />
                      </ScreenLink>
                    )
                  )}
                </header>
                <div className="card-body" inert={arranging}>
                  {content(card)}
                </div>
              </section>
            </li>
          );
        })}
      </ul>
      {!shown.length && !arranging && (
        <p>{t("Every card is hidden. Choose “Arrange” to bring some back.")}</p>
      )}
      {arranging && hidden.length > 0 && (
        <section className="card-tray" aria-label={t("Hidden cards")}>
          <h2>{t("Hidden cards")}</h2>
          <div className="choices">
            {hidden.map((card) => (
              <button key={card} type="button" onClick={() => place(card)}>
                <Icon name="plus" size={18} />
                {t(cardNames[card])}
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
