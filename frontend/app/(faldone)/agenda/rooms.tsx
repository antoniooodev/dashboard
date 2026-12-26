import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Solid } from "../art";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import {
  addDays,
  eventDays,
  fullDayLabel,
  instant,
  isDay,
  sentence,
  timeLabel,
} from "../week";
import {
  useAction,
  useReceipt,
  useKept,
  useResource,
  useWorkspace,
} from "../workspace";

export interface Room {
  id: string;
  name: string;
  kind: "room" | "equipment";
  location: string;
  active: boolean;
  revision: number;
}
interface Catalog {
  resources: Room[];
  can_manage: boolean;
}
interface Booking {
  /** Present only on the reader's own bookings. */
  id: string | null;
  starts_at: string;
  ends_at: string;
}

const kindLabel = (room: Room) =>
  room.kind === "room" ? t("Room") : t("Equipment");
const useCatalog = () => {
  const { id, revision } = useWorkspace();
  return useKept<Catalog>(`workspaces/${id}/calendar/resources`, revision);
};

/** Bookings that touch a day, with the hours they take on that day. */
function bookingsOn(bookings: Booking[], day: string, zone: string) {
  return bookings.flatMap((booking) => {
    const [from, through] = eventDays(
      { ...booking, event_day: day, last_day: day },
      zone,
    );
    if (day < from || day > through) return [];
    const start = from === day ? timeLabel(booking.starts_at, zone) : "00:00";
    const end = through === day ? timeLabel(booking.ends_at, zone) : "24:00";
    return [{ ...booking, hours: `${start}–${end}` }];
  });
}

function RoomRow({
  room,
  days,
  selected,
}: {
  room: Room;
  days: string[];
  selected: string;
}) {
  const { id, zone, revision, open } = useWorkspace();
  const { data, error } = useResource<Booking[]>(
    `workspaces/${id}/calendar/resources/${room.id}/bookings?from=${days[0]}&to=${days.at(-1)}`,
    revision,
  );
  return (
    <div className="room-row">
      <h3>{room.name}</h3>
      {days.map((day) => {
        const taken = bookingsOn(data ?? [], day, zone);
        const text = !data
          ? error === undefined
            ? "…"
            : t("Not available now")
          : taken.length
            ? t("Busy {names}", {
                names: taken.map(({ hours }) => hours).join(", "),
              })
            : t("Free::room");
        const sheet = `room:${room.id}/${day}`;
        return (
          <button
            key={day}
            type="button"
            data-selected={day === selected || undefined}
            data-taken={taken.length > 0 || undefined}
            data-opens={sheet}
            aria-label={`${room.name}, ${fullDayLabel(day)}, ${text}`}
            onClick={() => open(sheet)}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

/** Rooms under the hours, so that a free one shows beside the appointments. */
export function RoomRows({
  days,
  selected,
}: {
  days: string[];
  selected: string;
}) {
  const { open } = useWorkspace();
  const { data } = useCatalog();
  const rooms = data?.resources.filter(({ active }) => active) ?? [];
  if (!rooms.length && !data?.can_manage) return null;
  const listed = rooms.slice(0, 8);
  return (
    <section className="rooms" aria-label={t("Room availability")}>
      {listed.map((room) => (
        <RoomRow key={room.id} {...{ room, days, selected }} />
      ))}
      <p>
        <button
          type="button"
          className="button"
          data-opens="rooms:"
          onClick={() => open("rooms:")}
        >
          {rooms.length > listed.length
            ? t("All {count} rooms and resources", { count: rooms.length })
            : t("Rooms and resources")}
        </button>
      </p>
    </section>
  );
}

export function RoomsSheet() {
  const { today, open } = useWorkspace();
  const { data, error, retry } = useCatalog();
  return (
    <Sheet
      title={t("Rooms and resources")}
      kind={t("Calendar")}
      object="calendar"
    >
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <div>
          {data.resources.length ? (
            <ul className="room-list">
              {data.resources.map((room) => (
                <li key={room.id}>
                  <button
                    type="button"
                    data-opens={`room:${room.id}/${today}`}
                    onClick={() => open(`room:${room.id}/${today}`)}
                  >
                    <Solid
                      shape={room.kind === "room" ? "building" : "laptop"}
                    />
                    <strong>{room.name}</strong>
                    <span className="quiet">
                      {[
                        kindLabel(room),
                        room.location,
                        !room.active && t("can’t be booked"),
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="quiet">{t("There are no rooms or equipment yet.")}</p>
          )}
          {data.can_manage && (
            <div className="actions">
              <button
                type="button"
                className="button"
                data-opens="room-edit:new"
                onClick={() => open("room-edit:new")}
              >
                {t("Add a room or equipment")}
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Bookings of one room on one day, and the form to take it. */
export function RoomSheet({ id, day: opened }: { id: string; day: string }) {
  const {
    id: workspace,
    zone,
    today,
    revision,
    refresh,
    open,
  } = useWorkspace();
  const [day, setDay] = useState(isDay(opened) ? opened : today);
  const catalog = useCatalog();
  const room = catalog.data?.resources.find((item) => item.id === id);
  const path = `workspaces/${workspace}/calendar/resources/${id}/bookings`;
  const bookings = useResource<Booking[]>(
    isDay(day) ? `${path}?from=${day}&to=${day}` : null,
    revision,
  );
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("10:00");
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState("");
  const [asked, setAsked] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  if (!room)
    return (
      <Sheet title={t("Room")} kind={t("Calendar")} object="calendar">
        <SheetStatus
          error={catalog.error ?? (catalog.data ? 404 : undefined)}
          retry={catalog.retry}
        />
      </Sheet>
    );
  async function book() {
    setInvalid("");
    setDone("");
    const starts = instant(day, start, zone);
    const ends = instant(end <= start ? addDays(day, 1) : day, end, zone);
    if (!starts || !ends)
      return setInvalid(
        t(
          "This time doesn’t exist or repeats because the clocks change. Choose another one.",
        ),
      );
    if (Date.parse(starts) <= Date.now())
      return setInvalid(t("The booking must start in the future."));
    const body = JSON.stringify({ starts_at: starts, ends_at: ends });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      { 409: msg("It’s already busy at that time. Choose another one.") },
    );
    if (!saved) return;
    receipt("");
    setDone(t("Booked."));
  }
  async function cancel(booking: string) {
    setDone("");
    const removed = await run(
      () => request(`${path}/${booking}`, { method: "DELETE" }),
      { 409: msg("The booking is already over.") },
    );
    if (!removed) return;
    setAsked("");
    setDone(t("Booking cancelled."));
  }
  const taken = bookingsOn(bookings.data ?? [], day, zone);
  return (
    <Sheet
      title={room.name}
      kind={[kindLabel(room), room.location].filter(Boolean).join(", ")}
      object="calendar"
    >
      <div>
        <label className="field">
          {t("Day")}
          <input
            className="input"
            type="date"
            value={day}
            onChange={(event) => setDay(event.target.value)}
          />
        </label>
        {!bookings.data ? (
          isDay(day) && (
            <SheetStatus error={bookings.error} retry={bookings.retry} />
          )
        ) : taken.length ? (
          <ul className="bookings">
            {taken.map(({ id: own, hours, starts_at, ends_at }) => (
              <li key={starts_at}>
                <span>
                  <strong>{hours}</strong>
                  <span className="quiet">
                    {own ? t("Booked by you") : t("Busy::room")}
                  </span>
                </span>
                {own &&
                  Date.parse(ends_at) > Date.now() &&
                  (asked === own ? (
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => void cancel(own)}
                    >
                      {t("Confirm: cancel {hours}", { hours })}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button"
                      aria-label={t("Cancel the booking {hours}", { hours })}
                      onClick={() => setAsked(own)}
                    >
                      {t("Cancel::booking")}
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("{day} is free.", { day: sentence(fullDayLabel(day)) })}</p>
        )}
      </div>
      {room.active ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void book();
          }}
        >
          <div className="when-fields">
            <label className="field">
              {t("From::time")}
              <input
                className="input"
                type="time"
                value={start}
                required
                onChange={(event) => setStart(event.target.value)}
              />
            </label>
            <label className="field">
              {t("To::time")}
              <input
                className="input"
                type="time"
                value={end}
                required
                onChange={(event) => setEnd(event.target.value)}
              />
            </label>
          </div>
          <Problem>{invalid || problem}</Problem>
          {done && <p role="status">{done}</p>}
          <div className="actions">
            <button
              className="button primary"
              disabled={busy || !isDay(day) || !start || !end}
            >
              {t("Book")}
            </button>
          </div>
        </form>
      ) : (
        <p>{t("It can’t be booked now.")}</p>
      )}
      {catalog.data?.can_manage && (
        <p>
          <button
            type="button"
            className="link"
            data-opens={"room-edit:" + id}
            onClick={() => open("room-edit:" + id)}
          >
            {t("Edit name, location or availability")}
          </button>
        </p>
      )}
    </Sheet>
  );
}

export function RoomEditSheet({
  id,
  saved,
}: {
  id: string;
  saved: () => void;
}) {
  const { data, error, retry } = useCatalog();
  const room = data?.resources.find((item) => item.id === id);
  const missing =
    data && (!data.can_manage || (id !== "new" && !room)) ? 404 : undefined;
  return (
    <Sheet
      title={
        id === "new" ? t("New room or equipment") : (room?.name ?? t("Room"))
      }
      kind={t("Rooms and resources")}
      object="calendar"
    >
      {!data || missing ? (
        <SheetStatus error={error ?? missing} retry={retry} />
      ) : (
        <RoomForm key={room?.revision ?? 0} room={room} saved={saved} />
      )}
    </Sheet>
  );
}

function RoomForm({ room, saved }: { room?: Room; saved: () => void }) {
  const { id: workspace, refresh } = useWorkspace();
  const [draft, setDraft] = useState({
    name: room?.name ?? "",
    kind: room?.kind ?? "room",
    location: room?.location ?? "",
    active: room?.active ?? true,
  });
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const { active, ...fields } = draft;
  async function save() {
    const result = await run(
      () =>
        request(
          `workspaces/${workspace}/calendar/resources${room ? "/" + room.id : ""}`,
          {
            method: room ? "PUT" : "POST",
            body: JSON.stringify(
              room ? { ...fields, active, revision: room.revision } : fields,
            ),
          },
        ),
      {
        409: msg(
          "The name is already in use, the details have changed or there are bookings still to come.",
        ),
      },
    );
    if (result) saved();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="choices" role="group" aria-label={t("Type")}>
        {(
          [
            ["room", t("Room")],
            ["equipment", t("Equipment")],
          ] as const
        ).map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            aria-pressed={draft.kind === kind}
            onClick={() => setDraft({ ...draft, kind })}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="field">
        {t("Name")}
        <input
          className="input"
          required
          maxLength={120}
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </label>
      <label className="field">
        {t("Where it is")}
        <input
          className="input"
          maxLength={200}
          value={draft.location}
          onChange={(event) =>
            setDraft({ ...draft, location: event.target.value })
          }
        />
      </label>
      {room && (
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={active}
            onChange={(event) =>
              setDraft({ ...draft, active: event.target.checked })
            }
          />
          <span>{t("It can be booked")}</span>
        </label>
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn confirmed={clear} />}
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !draft.name.trim()}
        >
          {t("Save")}
        </button>
      </div>
    </form>
  );
}
