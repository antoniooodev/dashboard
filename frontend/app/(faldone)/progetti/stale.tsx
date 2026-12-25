export function Stale({ retry }: { retry: () => void }) {
  return (
    <p className="problem" role="alert">
      I dati potrebbero non essere aggiornati.{" "}
      <button type="button" className="link" onClick={retry}>
        Riprova
      </button>
    </p>
  );
}
