import { useEffect, useId, useRef, useState } from "react";
import { request } from "../../model";
import { Icon } from "../icons";
import { Problem, Sheet } from "../sheet";
import { useWorkspace } from "../workspace";
import {
  articleSheet,
  measure,
  useRights,
  useStock,
  useWarehousePath,
  type ArticleDetail,
  type ArticlePage,
} from "./model";
import { formLabels, MovementForm, type FormKind } from "./movement-form";
import { ArticleSolid, usePlaces } from "./parts";

/** Reads codes from pictures. Only some browsers have it. */
interface Detector {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
}
declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => Detector;
  }
}
const formats = ["ean_13", "ean_8", "upc_a", "code_39", "code_128", "itf"];
/** A camera sees the same label many times in a second. */
const pause = 250;

/** Points the camera and calls back with every new code. */
function Camera({ read }: { read: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    const Reader = window.BarcodeDetector;
    const picture = video.current;
    if (!Reader || !picture) return;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let last = "";
    const detector = new Reader({ formats });
    async function look() {
      if (ended) return;
      const [found] = await detector.detect(picture!).catch(() => []);
      if (ended) return;
      if (found && found.rawValue !== last) {
        last = found.rawValue;
        navigator.vibrate?.(40);
        latest.current(found.rawValue);
      }
      timer = setTimeout(() => void look(), pause);
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then(async (camera) => {
        if (ended) return camera.getTracks().forEach((track) => track.stop());
        stream = camera;
        picture.srcObject = camera;
        await picture.play();
        await look();
      })
      .catch(() => setRefused(true));
    return () => {
      ended = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  return refused ? (
    <p className="stock-hint">
      Non riesco a usare la fotocamera. Controlla il permesso del browser,
      oppure scrivi il codice.
    </p>
  ) : (
    <div className="viewfinder">
      <video ref={video} muted playsInline aria-label="Fotocamera" />
      <span aria-hidden="true" />
    </div>
  );
}

const kinds = ["out", "in", "move"] as const satisfies FormKind[];

/** One code after another: the camera, a reader or the keyboard. */
export function ScanSheet() {
  const { open } = useWorkspace();
  const { moves } = useRights();
  const path = useWarehousePath();
  const places = usePlaces().data?.places;
  const form = useId();
  const [text, setText] = useState("");
  const [item, setItem] = useState("");
  const [kind, setKind] = useState<FormKind>("out");
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  const { data } = useStock<ArticleDetail>(item ? "/articles/" + item : null);
  const camera = typeof window !== "undefined" && "BarcodeDetector" in window;
  async function read(input: string) {
    const code = input.trim();
    if (!code) return;
    setProblem("");
    setMessage("");
    const place = places?.find((one) => one.code === code.toUpperCase());
    if (place) return open("stock-place:" + place.id);
    try {
      const { items } = await request<ArticlePage>(
        `${path}/articles?q=${encodeURIComponent(code)}`,
      );
      // A scanned code is exact. Something similar would be another article.
      const found = items.find(
        (one) =>
          one.barcode === code ||
          one.barcode === "0" + code ||
          one.code === code.toUpperCase(),
      );
      if (!found) {
        setItem("");
        return setProblem(`Nessun articolo ha il codice ${code}.`);
      }
      setItem(found.id);
      setText("");
    } catch {
      setProblem("Connessione non riuscita. Riprova.");
    }
  }
  return (
    <Sheet
      title="Scansiona un codice"
      kind="Magazzino"
      object="label"
      foot={
        data?.stock &&
        moves && (
          <button form={form} className="button primary">
            {formLabels[kind][1]}
          </button>
        )
      }
    >
      <div>
        {camera && <Camera read={(code) => void read(code)} />}
        <form
          className="scan-code"
          onSubmit={(event) => {
            event.preventDefault();
            void read(text);
          }}
        >
          <label className="find">
            <Icon name="scan" size={18} />
            <input
              type="text"
              data-first-field=""
              aria-label="Codice"
              placeholder="Codice a barre, codice o posto"
              autoComplete="off"
              maxLength={40}
              value={text}
              onChange={({ target }) => setText(target.value)}
            />
          </label>
          <button className="button" disabled={!text.trim()}>
            Trova
          </button>
        </form>
        <p role="status" className="stock-hint" hidden={!message}>
          {message}
        </p>
        <Problem>{problem}</Problem>
        {!item && !message && (
          <p className="quiet">
            {camera
              ? "Inquadra l’etichetta. Funziona anche con un lettore USB, o scrivendo il codice."
              : "Questo browser non legge i codici con la fotocamera. Usa un lettore USB, oppure scrivi il codice."}
          </p>
        )}
        {data?.stock && (
          <>
            <button
              type="button"
              className="stock-row"
              onClick={() => open(articleSheet(data.id))}
            >
              <ArticleSolid item={data} />
              <span className="stock-text">
                <strong>{data.name}</strong>
                <span>
                  {[data.stock.place, measure(data.stock.free, data.unit)]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </span>
            </button>
            {moves && (
              <>
                <div
                  className="choices track"
                  role="group"
                  aria-label="Che cosa fai"
                >
                  {kinds.map((one) => (
                    <button
                      key={one}
                      type="button"
                      aria-pressed={kind === one}
                      onClick={() => setKind(one)}
                    >
                      {formLabels[one][0]}
                    </button>
                  ))}
                </div>
                <MovementForm
                  key={kind + data.id}
                  form={form}
                  kind={kind}
                  article={data}
                  done={(next) => {
                    setItem("");
                    setMessage(next + " Puoi passare al prossimo.");
                  }}
                />
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
