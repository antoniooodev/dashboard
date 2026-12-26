import { useState } from "react";
import { localEventDay, request } from "../model";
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
  >(comments, (page) => page.items, "before", "Mostra i precedenti");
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
        422: "Una delle persone nominate non può più leggere la nota. Togli il suo nome e riprova.",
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
          Scrivi un commento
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
            Scrivi @ e un nome per avvisare chi può leggere la nota.
          </p>
        )}
        <div className="actions">
          <button className="button" disabled={busy || !text.trim()}>
            Commenta
          </button>
        </div>
      </form>
      <Problem>{problem}</Problem>
      {!data ? (
        error === undefined ? (
          <p role="status">Carico i commenti…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a caricare i commenti.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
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
        <p className="quiet">Non ci sono ancora commenti.</p>
      )}
      {pager}
    </>
  );
}
