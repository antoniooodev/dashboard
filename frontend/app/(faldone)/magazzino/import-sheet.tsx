import { useMemo, useState } from "react";
import { request } from "../../model";
import { AreaObject } from "../art";
import { FileMark } from "../form-parts";
import { Problem, Sheet, useSheetFrame } from "../sheet";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  columns,
  decode,
  guessColumns,
  parseCsv,
  readRows,
  type Column,
  type RowProblem,
  type Table,
} from "./csv";
import { plural, useWarehousePath } from "./model";
import { LineField } from "./parts";

const rowLimit = 1000;
const sizeLimit = 1024 * 1024;
const shown = 8;
/** The ones that most sheets have. The others follow when somebody asks. */
const usual: Column[] = ["name", "code", "quantity", "place"];

const explanations: Record<string, string> = {
  name: "Manca il nome",
  code: "Codice doppio, già usato o con segni non ammessi",
  barcode: "Codice a barre doppio, già usato o non valido",
  quantity: "La quantità non è un numero",
  minimum: "La scorta minima non è un numero",
  unit_cost: "Il costo non è un numero",
  place: "Serve un posto come A-01-1",
};

/** Brings in the sheet that people used before. Nothing is written until the end. */
export function ImportSheet() {
  const { refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = useWarehousePath() + "/import";
  const [file, setFile] = useState<{ name: string; table: Table } | null>(null);
  const [chosen, setChosen] = useState<Partial<Record<Column, number>>>({});
  const [all, setAll] = useState(false);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  /** Rows that the server refused, for the columns that were chosen then. */
  const [checked, setChecked] = useState<RowProblem[] | null>(null);
  const [done, setDone] = useState(0);
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const read = useMemo(
    () => (file ? readRows(file.table, chosen) : null),
    [file, chosen],
  );
  const problems = [...(read?.problems ?? []), ...(checked ?? [])];
  const wrong = new Set(problems.map(({ row }) => row));
  const good = read?.rows.filter((_, row) => !wrong.has(row)) ?? [];

  async function check(table: Table, mapping: Partial<Record<Column, number>>) {
    setChosen(mapping);
    setChecked(null);
    if (mapping.name === undefined) return;
    const { rows, problems: unreadable } = readRows(table, mapping);
    const bad = new Set(unreadable.map(({ row }) => row));
    const sent = rows.flatMap((row, at) => (bad.has(at) ? [] : [{ row, at }]));
    if (!sent.length) return setChecked([]);
    const answer = await run(() =>
      request<{ problems: RowProblem[] }>(path, {
        method: "POST",
        body: JSON.stringify({ rows: sent.map(({ row }) => row) }),
      }),
    );
    if (answer)
      setChecked(
        answer.value.problems.map(({ row, field }) => ({
          row: sent[row].at,
          field,
        })),
      );
  }
  async function take(next: File | undefined) {
    setRefused("");
    if (!next) return;
    if (next.size > sizeLimit)
      return setRefused("Il file supera 1 MB. Dividilo in più parti.");
    const table = parseCsv(decode(await next.arrayBuffer()));
    if (!table.rows.length || table.heads.length < 2)
      return setRefused(
        "Non trovo una tabella. Dal foglio di calcolo salva come CSV, con i titoli nella prima riga.",
      );
    if (table.rows.length > rowLimit)
      return setRefused(
        `Le righe sono ${table.rows.length}: se ne importano ${rowLimit} per volta.`,
      );
    setFile({ name: next.name, table });
    await check(table, guessColumns(table.heads));
  }
  async function save() {
    const body = JSON.stringify({ rows: good, apply: true });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      {
        422: "Nel frattempo qualche codice è stato usato. Ricontrolla il file.",
      },
    );
    if (saved) setDone(good.length);
    else if (file) void check(file.table, chosen);
  }
  if (done)
    return (
      <Sheet
        title={plural(done, "articolo importato", "articoli importati")}
        kind="Importa"
        object="pallet"
        foot={
          <button type="button" className="button primary" onClick={close}>
            Vai al magazzino
          </button>
        }
      >
        <p>
          Le quantità sono entrate come movimenti, quindi la storia parte da
          oggi. Le etichette sono pronte da stampare.
        </p>
      </Sheet>
    );
  const title = !file
    ? "Porta qui il tuo elenco"
    : wrong.size
      ? `${plural(file.table.rows.length, "riga letta", "righe lette")}, ${wrong.size} da sistemare`
      : plural(file.table.rows.length, "riga letta", "righe lette");
  return (
    <Sheet
      title={title}
      kind="Importa"
      object="pallet"
      foot={
        file && (
          <button
            type="button"
            className="button primary"
            disabled={busy || !checked || !good.length}
            onClick={() => void save()}
          >
            {good.length === 1
              ? "Importa 1 articolo"
              : `Importa ${good.length} articoli`}
          </button>
        )
      }
    >
      <div>
        <label
          className={file ? "import-file" : "drop"}
          data-over={over || undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            void take(event.dataTransfer.files[0]);
          }}
        >
          {file ? (
            <FileMark name={file.name} />
          ) : (
            <AreaObject name="documents" />
          )}
          <span>
            <strong>{file ? file.name : "Scegli un file CSV"}</strong>
            <span className="quiet">
              {file
                ? "Cambia file"
                : "Oppure trascinalo qui. Fino a 1.000 righe."}
            </span>
          </span>
          <input
            type="file"
            className="visually-hidden"
            accept=".csv,.txt,.tsv,text/csv"
            onChange={({ target }) => {
              void take(target.files?.[0]);
              // The same file can be chosen again after a correction.
              target.value = "";
            }}
          />
        </label>
        <Problem>{refused || problem}</Problem>
        {file && (
          <>
            <section className="import-columns" aria-label="Colonne">
              {(Object.keys(columns) as Column[])
                .filter(
                  (column) =>
                    all ||
                    usual.includes(column) ||
                    chosen[column] !== undefined,
                )
                .map((column) => (
                  <LineField key={column} label={columns[column]}>
                    {(id) => (
                      <select
                        id={id}
                        className="filter"
                        value={chosen[column] ?? ""}
                        onChange={({ target }) => {
                          const next = { ...chosen };
                          if (target.value) next[column] = Number(target.value);
                          else delete next[column];
                          void check(file.table, next);
                        }}
                      >
                        <option value="">Nessuna colonna</option>
                        {file.table.heads.map((head, at) => (
                          <option key={at} value={at}>
                            Colonna “{head || at + 1}”
                          </option>
                        ))}
                      </select>
                    )}
                  </LineField>
                ))}
              {!all && (
                <button
                  type="button"
                  className="link"
                  onClick={() => setAll(true)}
                >
                  Altre colonne
                </button>
              )}
            </section>
            {chosen.name === undefined ? (
              <p className="problem" role="alert">
                Scegli almeno la colonna con il nome dell’articolo.
              </p>
            ) : (
              problems.length > 0 && (
                <section>
                  <h3>Da sistemare</h3>
                  <ul className="settings-list import-problems">
                    {problems.slice(0, shown).map(({ row, field }) => (
                      <li key={row + field}>
                        <div>
                          <strong>
                            Riga {row + 2}
                            {/* The first row of the file holds the heads. */}
                            {file.table.rows[row]?.[chosen.name ?? 0] &&
                              ", " + file.table.rows[row][chosen.name ?? 0]}
                          </strong>
                          <span>
                            {explanations[field] ?? "Dato non valido"}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="quiet">
                    {problems.length > shown &&
                      `E altre ${problems.length - shown}. `}
                    Queste righe restano fuori. Correggile nel file e caricalo
                    di nuovo, oppure importa le altre.
                  </p>
                </section>
              )
            )}
            {checked && !problems.length && (
              <p role="status">Tutte le righe sono a posto.</p>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
