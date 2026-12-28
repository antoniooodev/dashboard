"use client";

import { t } from "../../text";
import type { Attention } from "../attention";
import { Icon } from "../icons";

import { FreshSignIn, Problem } from "../sheet";
import { useWaiting, type Waiting } from "../waiting";

/** Everything that waits for the reader's answer, in one place. */
export function Queue({
  attention,
  unavailable,
  asked,
  openSheet: open,
  putAway,
}: {
  attention: Attention | undefined;
  unavailable: boolean;
  asked: boolean;
  openSheet: (sheet: string) => void;
  putAway: () => void;
}) {
  const { waiting, count, hidden, busy, problem, fresh, clear, result } =
    useWaiting(attention);
  const [first, ...others] = waiting;
  const link = ({ sheet, title }: Waiting) => (
    <button
      type="button"
      className="link"
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      {title}
    </button>
  );

  return (
    <aside
      className="panel queue"
      aria-label={t("Your turn")}
      data-asked={asked || undefined}
      data-calm={!count || undefined}
    >
      <div className="queue-scroll">
        <div className="queue-stack" data-more={count > 1 || undefined}>
          <div className="queue-card">
            <div className="queue-head">
              <h2>{t("Your turn")}</h2>
              <span className="queue-count">
                {count}
                <span className="visually-hidden"> {t("waiting")}</span>
              </span>
              <button
                type="button"
                className="square bare queue-away"
                onClick={putAway}
                aria-label={t("Put “Your turn” away")}
                title={t("Put “Your turn” away")}
              >
                <Icon name="minus" />
              </button>
            </div>
            <Problem>{problem}</Problem>
            {fresh && <FreshSignIn confirmed={clear} />}
            {unavailable && (
              <Problem>{t("The list may not be up to date.")}</Problem>
            )}
            {first && (
              <>
                <div className="queue-first">
                  {first.figure && (
                    <p
                      className={
                        "queue-figure" + (first.accept ? " words" : "")
                      }
                    >
                      {first.figure}
                    </p>
                  )}
                  <h3 className={first.figure ? "" : "queue-figure words"}>
                    {first.accept ? link(first) : first.title}
                  </h3>
                  <p>{first.detail}</p>
                </div>
                <div className="actions">
                  {first.accept && first.refuse ? (
                    [first.accept, first.refuse].map(
                      ({ label, name, act }, index) => (
                        <button
                          key={label}
                          type="button"
                          className={"button" + (index ? "" : " primary")}
                          disabled={busy}
                          onClick={act}
                          aria-label={name}
                        >
                          {label}
                        </button>
                      ),
                    )
                  ) : (
                    <button
                      type="button"
                      className="button primary"
                      data-opens={first.sheet}
                      onClick={() => open(first.sheet)}
                    >
                      {t("Look and decide")}
                    </button>
                  )}
                </div>
              </>
            )}
            {attention && count === 0 && !unavailable && (
              <div className="empty">
                <img src="/art/calm.webp" alt="" width={150} height={150} />
                <p>
                  {t(
                    "Nothing is waiting. No invitations, expenses or hours need your answer.",
                  )}
                </p>
              </div>
            )}
          </div>
        </div>
        <ul className="queue-list">
          {others.map((item) => (
            <li key={item.key}>
              <div>
                <h3>
                  {link(item)}
                  {item.figure && ", " + item.figure}
                </h3>
                <p>{item.detail}</p>
              </div>
              <div className="actions">
                {item.accept && item.refuse ? (
                  [item.accept, item.refuse].map(({ name, act }, index) => (
                    <button
                      key={name}
                      type="button"
                      className="square bare"
                      disabled={busy}
                      onClick={act}
                      aria-label={name}
                      title={name}
                    >
                      <Icon name={index ? "close" : "check"} />
                    </button>
                  ))
                ) : (
                  <button
                    type="button"
                    className="square bare"
                    onClick={() => open(item.sheet)}
                    aria-label={t("Look and decide: {title}", {
                      title: item.title,
                    })}
                  >
                    <Icon name="forward" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {hidden > 0 && (
          <p className="queue-note">
            {t("{hidden} more will appear here once you’ve answered these.", {
              hidden,
            })}
          </p>
        )}
        <p role="status" className="queue-result">
          {result}
        </p>
      </div>
    </aside>
  );
}
