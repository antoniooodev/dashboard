import { useState } from "react";
import { localEventDay, request } from "../../model";
import { Problem } from "../sheet";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

interface Comment {
  id: string;
  author: string;
  body: string;
  created_at: string;
}

export function NoteComments({ path }: { path: string }) {
  const { zone } = useWorkspace();
  const [added, setAdded] = useState(0);
  const [text, setText] = useState("");
  const { data, error, retry } = useResource<{
    items: Comment[];
    next: string | null;
  }>(path + "/comments", added);
  const { run, busy, problem } = useAction(() => undefined);
  const receipt = useReceipt();
  async function send() {
    const body = JSON.stringify({ body: text.trim() });
    const sent = await run(() =>
      request(path + "/comments", {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (!sent) return;
    setText("");
    setAdded((count) => count + 1);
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
            className="input"
            rows={2}
            maxLength={4000}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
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
      ) : data.items.length ? (
        <ul className="remarks">
          {data.items.map((comment) => (
            <li key={comment.id}>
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
      {data?.next && (
        <p className="quiet">
          Qui vedi gli ultimi 20 commenti. Gli altri sono nella scheda completa.
        </p>
      )}
    </>
  );
}
