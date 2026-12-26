import { useState } from "react";
import { localEventDay, request } from "../model";
import { msg, t } from "../text";
import { useMentions } from "./mentions";
import { usePages } from "./pages";
import { Face } from "./person";
import { Problem } from "./sheet";
import { fullDayLabel, timeLabel } from "./week";
import { useAction, useReceipt, useWorkspace } from "./workspace";

interface Comment {
  id: string;
  author: string;
  body: string;
  created_at: string;
}

/** Comments of a note or a task. Notes also notify the people named with @. */
export function Comments({
  path,
  mention = false,
}: {
  path: string;
  mention?: boolean;
}) {
  const { zone } = useWorkspace();
  const comments = path + "/comments";
  const [text, setText] = useState("");
  const { data, items, pager, error, retry } = usePages<
    { items: Comment[]; next: string | null },
    Comment
  >(comments, (page) => page.items, "before", t("Show earlier ones"));
  const mentions = useMentions({
    path: mention ? comments + "/mention-options" : null,
    value: text,
    change: setText,
  });
  const { run, busy, problem } = useAction(retry);
  const receipt = useReceipt();
  async function send() {
    const content = text.trim();
    const people = mentions.mentioned(content);
    const body = JSON.stringify({
      body: content,
      ...(people.length > 0 && { mentions: people }),
    });
    const sent = await run(
      () => request(comments, { method: "POST", headers: receipt(body), body }),
      {
        422: msg(
          "One of the people you mentioned can no longer read the note. Remove their name and try again.",
        ),
      },
    );
    if (!sent) return;
    receipt("");
    setText("");
    mentions.clear();
  }
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label className="field">
          {t("Write a comment")}
          <textarea
            ref={mentions.field}
            className="input"
            rows={2}
            maxLength={4000}
            {...mentions.properties}
            onKeyDown={(event) => void mentions.keyDown(event)}
          />
        </label>
        {mentions.suggestions}
        {mention && (
          <p className="quiet">
            {t("Type @ and a name to alert someone who can read the note.")}
          </p>
        )}
        <div className="actions">
          <button className="button" disabled={busy || !text.trim()}>
            {t("Comment")}
          </button>
        </div>
      </form>
      <Problem>{problem}</Problem>
      {!data ? (
        error === undefined ? (
          <p role="status" className="loading">
            {t("Loading comments…")}
          </p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t load the comments.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )
      ) : items.length ? (
        <ul className="remarks">
          {items.map((comment) => (
            <li key={comment.id}>
              <Face person={{ name: comment.author }} workspace="" />
              <p className="quiet">
                {comment.author},{" "}
                {fullDayLabel(localEventDay(comment.created_at, zone))}{" "}
                {timeLabel(comment.created_at, zone)}
              </p>
              <p>{comment.body}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">{t("There are no comments yet.")}</p>
      )}
      {pager}
    </>
  );
}
