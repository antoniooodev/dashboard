import { useDirectPresence } from "./use-direct-presence";

export function ChatDirectPresence({
  path,
  prefix,
  expire,
}: {
  path: string;
  prefix: string;
  expire: () => void;
}) {
  const { visible, sharing, starting, issue, toggle } = useDirectPresence(
    path,
    prefix,
    expire,
  );
  return (
    <div className="chat-status">
      <button
        type="button"
        className="secondary"
        aria-pressed={sharing}
        disabled={starting}
        onClick={() => void toggle()}
      >
        Mostra la mia presenza
      </button>
      {visible && (
        <span role="status">
          L’altra persona è online in questa conversazione.
        </span>
      )}
      {issue && <span role="alert">{issue}</span>}
    </div>
  );
}
