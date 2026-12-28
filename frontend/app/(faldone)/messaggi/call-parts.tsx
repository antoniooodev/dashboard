import { t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { nearDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import { callLength, callOutcome, type CallItem } from "./calls";
import type { Thread } from "./chat";
import { usePhone } from "./phone";

/** Calls the people of the conversation, with or without video. */
export function CallButtons({
  thread,
  narrow,
}: {
  thread: Thread;
  /** Room for one button only. Video starts from the call. */
  narrow: boolean;
}) {
  const { call, active, busy } = usePhone();
  const disabled = busy || active === thread.id;
  return (
    <div className="call-buttons">
      <IconButton
        icon="phone"
        label={t("Call")}
        disabled={disabled}
        onClick={() => call(thread, false)}
      />
      {!narrow && (
        <IconButton
          icon="camera"
          label={t("Video call")}
          disabled={disabled}
          onClick={() => call(thread, true)}
        />
      )}
    </div>
  );
}

/** A call goes on here without the reader. */
export function CallBanner({ thread }: { thread: Thread }) {
  const { going, active, call, busy } = usePhone();
  const item = going.find(({ thread_id }) => thread_id === thread.id);
  // While it rings, its own card asks for the answer.
  if (!item || active === thread.id || item.state === "ringing") return null;
  const inside = item.people.filter(({ state }) => state === "joined");
  return (
    <div className="call-banner" role="status">
      <Icon name={item.video ? "camera" : "phone"} />
      <p>
        <strong>{t("Call in progress")}</strong>{" "}
        {inside.map(({ name }) => name).join(", ")}
      </p>
      <button
        type="button"
        className="button primary"
        disabled={busy}
        onClick={() => call(thread, item.video)}
      >
        {t("Join")}
      </button>
    </div>
  );
}

/** A call that is over, between the messages. */
export function PastCall({
  call,
  day,
  again,
}: {
  call: CallItem;
  day: string | null;
  again?: () => void;
}) {
  const { zone, today } = useWorkspace();
  const missed = !call.own && call.state === "missed";
  const length = callLength(call);
  return (
    <li className="past-call" data-missed={missed || undefined}>
      {day && <p className="message-day">{nearDayLabel(day, today)}</p>}
      <div>
        <Icon name={call.video ? "camera" : "phone"} size={18} />
        <p>
          <strong>{callOutcome(call)}</strong>
          <span>
            {[
              call.group && !call.own && call.caller.name,
              timeLabel(call.started_at, zone),
              length,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </p>
        {again && (
          <button type="button" className="link" onClick={again}>
            {t("Call again")}
          </button>
        )}
      </div>
    </li>
  );
}
