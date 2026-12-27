import { useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { LinkBox } from "../link-box";
import { Problem } from "../sheet";
import { dayInSentence, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import {
  useFeeds,
  type Feed,
  type FeedFailure,
  type FeedProvider,
} from "./feeds";
import { sources } from "./period";

/** Where each service keeps the address of a calendar. */
const steps: Record<FeedProvider, Message[]> = {
  google: [
    msg("On a computer, open Google Calendar, then Settings."),
    msg("Choose your calendar on the left, then “Integrate calendar”."),
    msg("Copy the “Secret address in iCal format”."),
  ],
  apple: [
    msg("Open the Calendar app on your iPhone, iPad or Mac."),
    msg(
      "Open the details of the iCloud calendar and turn on “Public Calendar”.",
    ),
    msg("Copy the link that appears."),
  ],
  microsoft: [
    msg(
      "Open Outlook on the web, then Settings, Calendar, “Shared calendars”.",
    ),
    msg("Under “Publish a calendar”, choose the calendar and publish it."),
    msg("Copy the ICS link."),
  ],
  other: [
    msg("Copy the iCal or ICS address of the calendar and paste it here."),
  ],
};
const pages: Partial<Record<FeedProvider, string>> = {
  google: "https://calendar.google.com/calendar/u/0/r/settings",
  apple: "https://www.icloud.com/calendar",
  microsoft:
    "https://outlook.live.com/calendar/0/options/calendar/SharedCalendars",
};
const failures: Record<FeedFailure, Message> = {
  address: msg(
    "The address isn’t valid. It must be an https or webcal address.",
  ),
  content: msg(
    "The address answers, but not with a calendar. Copy the iCal one.",
  ),
  network: msg("The service doesn’t answer now. Try again shortly."),
  refused: msg(
    "The service refuses the address. Check that you copied it whole.",
  ),
};
const providers = Object.keys(steps) as FeedProvider[];

function Connect({ done }: { done: (feed: Feed) => void }) {
  const { id: workspace, refresh } = useWorkspace();
  const [provider, setProvider] = useState<FeedProvider | null>(null);
  const [id] = useState(() => crypto.randomUUID());
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [refused, setRefused] = useState("");
  const { run, busy, problem } = useAction(refresh);
  async function connect() {
    if (!provider) return;
    setRefused("");
    const saved = await run(
      () =>
        request<Feed>(`workspaces/${workspace}/calendar/feeds/${id}`, {
          method: "PUT",
          body: JSON.stringify({
            provider,
            name: name.trim() || t(sources[provider]),
            address,
          }),
        }).catch((reason: unknown) => {
          const failure =
            reason instanceof ApiError &&
            (reason.answer as { failure?: FeedFailure } | undefined)?.failure;
          if (!failure || !failures[failure]) throw reason;
          setRefused(t(failures[failure]));
          return null;
        }),
      { 409: msg("You already have 12 connected calendars.") },
    );
    if (saved?.value) done(saved.value);
  }
  return (
    <form
      className="feed-form"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <div
        className="feed-providers"
        role="group"
        aria-label={t("Calendar service")}
      >
        {providers.map((entry) => (
          <button
            key={entry}
            type="button"
            aria-pressed={provider === entry}
            onClick={() => setProvider(entry)}
          >
            {t(sources[entry])}
          </button>
        ))}
      </div>
      {provider && (
        <>
          <ol className="feed-steps">
            {steps[provider].map((step, index) => (
              <li key={index}>
                {t(step)}
                {index === 0 && pages[provider] && (
                  <>
                    {" "}
                    <a
                      className="link"
                      href={pages[provider]}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t("Open the page")}
                    </a>
                  </>
                )}
              </li>
            ))}
          </ol>
          <label className="field">
            {t("Address of the calendar")}
            <input
              className="input"
              required
              maxLength={2000}
              autoComplete="off"
              spellCheck={false}
              inputMode="url"
              placeholder="https://…/basic.ics"
              value={address}
              onChange={({ target }) => setAddress(target.value)}
            />
          </label>
          <label className="field">
            {t("Name here")}
            <input
              className="input"
              maxLength={80}
              placeholder={t(sources[provider])}
              value={name}
              onChange={({ target }) => setName(target.value)}
            />
          </label>
          <p className="quiet">
            {t(
              "Only you see these events. The address is kept encrypted, and nobody can read it back.",
            )}
          </p>
          <Problem>{refused || problem}</Problem>
          <div className="actions">
            <button
              className="button primary"
              disabled={busy || !address.trim()}
            >
              {busy ? t("Reading the calendar…") : t("Connect")}
            </button>
          </div>
        </>
      )}
    </form>
  );
}

/** Calendars of other services that update here by themselves. */
export function Feeds() {
  const { id, zone, today, revision, refresh } = useWorkspace();
  const { data, error, retry } = useFeeds(id, revision);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const path = `workspaces/${id}/calendar/feeds`;
  if (!data)
    return (
      <section>
        <h3>{t("Google, Apple, Outlook and others")}</h3>
        {error === undefined ? (
          <p role="status" className="loading">
            {t("Loading…")}
          </p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t load the calendars.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )}
      </section>
    );
  if (!data.available) return null;
  const { feeds } = data;
  return (
    <section>
      <h3>{t("Google, Apple, Outlook and others")}</h3>
      <p className="quiet">
        {t(
          "Their events appear here and update by themselves every {count} minutes while Forma is open.",
          { count: data.fresh_minutes },
        )}
      </p>
      {feeds.length > 0 && (
        <ul className="bookings">
          {feeds.map((feed) => (
            <li key={feed.id}>
              <AreaObject name="calendar" />
              <span>
                <strong>{feed.name}</strong>
                <span className={feed.failure ? "problem" : "quiet"}>
                  {feed.failure
                    ? t(failures[feed.failure])
                    : t("{count} events, updated {day} at {time}", {
                        count: feed.events,
                        day: dayInSentence(
                          localEventDay(feed.synced_at!, zone),
                          today,
                        ),
                        time: timeLabel(feed.synced_at!, zone),
                      })}
                </span>
              </span>
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={t("Disconnect {name}", { name: feed.name })}
                onClick={() =>
                  void run(() =>
                    request(`${path}/${feed.id}`, { method: "DELETE" }),
                  )
                }
              >
                {t("Disconnect")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {added && <p role="status">{added}</p>}
      <Problem>{problem}</Problem>
      {adding || !feeds.length ? (
        <Connect
          key={feeds.length}
          done={(feed) => {
            setAdding(false);
            setAdded(
              t("{name} is connected: {count} events.", {
                name: feed.name,
                count: feed.events,
              }),
            );
          }}
        />
      ) : (
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => {
              setAdded("");
              setAdding(true);
            }}
          >
            {t("Connect another calendar")}
          </button>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void run(() =>
                request(path + "/refresh", {
                  method: "POST",
                  body: JSON.stringify({ now: true }),
                }),
              )
            }
          >
            {busy ? t("Updating…") : t("Update now")}
          </button>
        </div>
      )}
    </section>
  );
}

/** The other direction: this calendar in Google, Apple or Outlook. */
export function Subscription() {
  const { id, zone, today, revision, refresh } = useWorkspace();
  const { data } = useFeeds(id, revision);
  const [address, setAddress] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const path = `workspaces/${id}/calendar/feeds/subscription/address`;
  if (!data) return null;
  const { subscription } = data;
  return (
    <section>
      <h3>{t("See this calendar in the others")}</h3>
      <p className="quiet">
        {t(
          "A private address that Google, Apple and Outlook read again by themselves. Whoever has it can read your events, so don’t share it.",
        )}
      </p>
      {!data.reachable && (
        <p className="quiet">
          {t(
            "This copy runs on your computer, so only calendar apps on the same computer can read the address.",
          )}
        </p>
      )}
      {address ? (
        <LinkBox url={address} />
      ) : (
        subscription && (
          <p>
            {subscription.read_at
              ? t("Active. Last read {day} at {time}.", {
                  day: dayInSentence(
                    localEventDay(subscription.read_at, zone),
                    today,
                  ),
                  time: timeLabel(subscription.read_at, zone),
                })
              : t("Active. No calendar has read it yet.")}
          </p>
        )
      )}
      <Problem>{problem}</Problem>
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void run(() =>
              request<{ address: string }>(path, { method: "PUT" }),
            ).then((saved) => saved && setAddress(saved.value.address))
          }
        >
          {subscription
            ? t("Make a new address, and stop the old one")
            : t("Make the address")}
        </button>
        {subscription && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void run(() => request(path, { method: "DELETE" })).then(
                (saved) => saved && setAddress(""),
              )
            }
          >
            {t("Turn off")}
          </button>
        )}
      </div>
    </section>
  );
}
