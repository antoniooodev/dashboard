import { useEffect, useRef, useState, type RefObject } from "react";
import { languages, type Language } from "../../languages";
import { language, t } from "../../text";
import { Problem } from "../sheet";
import type { Engine } from "./engine";

/** Reads the words of a scan, and lays them where the picture has them. */
export function WordsPanel({
  engine,
  picture,
  filename,
  done,
}: {
  engine: RefObject<Engine | null>;
  picture: boolean;
  filename: string;
  /** Receives the document with its words. */
  done?: (bytes: Uint8Array) => void | Promise<void>;
}) {
  const [chosen, setChosen] = useState<Language[]>([language()]);
  const [step, setStep] = useState<{ done: number; all: number }>();
  const [text, setText] = useState<string>();
  const [made, setMade] = useState<Uint8Array>();
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState(false);
  const work = useRef<AbortController>(undefined);
  useEffect(() => () => work.current?.abort(), []);
  async function read() {
    const abort = (work.current = new AbortController());
    setProblem("");
    setText(undefined);
    setCopied(false);
    setStep({ done: 0, all: 1 });
    try {
      const { pictureToPdf, recognize, withWords } =
        await import("./recognition");
      const pictures = (await engine.current?.pictures?.()) ?? [];
      if (!pictures.length) return setText("");
      setStep({ done: 0, all: pictures.length });
      const pages = await recognize(
        pictures,
        chosen,
        (count) => setStep({ done: count, all: pictures.length }),
        abort.signal,
      );
      const bytes = await engine.current!.bytes();
      const document = await withWords(
        picture ? await pictureToPdf(bytes, filename) : bytes,
        pages,
      );
      if (abort.signal.aborted) return;
      setText(
        pages
          .map((page) => page.text)
          .filter(Boolean)
          .join("\n\n"),
      );
      if (!pages.some((page) => page.text))
        return setProblem(t("No text was found on these pages."));
      // A picture stays as it is, and its PDF is made when it is asked for.
      if (picture) setMade(document);
      else await done?.(document);
    } catch {
      if (!abort.signal.aborted)
        setProblem(t("The text couldn’t be read. Try again."));
    } finally {
      setStep(undefined);
    }
  }
  return (
    <>
      <h3>{t("Recognize text")}</h3>
      <p className="quiet">
        {t(
          "The text of scans and photos becomes text to select, copy and search. The document is read on this device.",
        )}
      </p>
      <fieldset className="reader-languages" disabled={step !== undefined}>
        <legend>{t("Languages in the document")}</legend>
        {(Object.keys(languages) as Language[]).map((entry) => (
          <label key={entry} className="check">
            <input
              type="checkbox"
              checked={chosen.includes(entry)}
              onChange={({ target }) =>
                setChosen(
                  target.checked
                    ? [...chosen, entry]
                    : chosen.filter((other) => other !== entry),
                )
              }
            />
            <span lang={entry}>{languages[entry]}</span>
          </label>
        ))}
      </fieldset>
      <div className="actions">
        {step ? (
          <button
            type="button"
            className="button"
            onClick={() => work.current?.abort()}
          >
            {t("Stop")}
          </button>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={!chosen.length}
            onClick={() => void read()}
          >
            {t("Read the text")}
          </button>
        )}
      </div>
      {step && (
        <div role="status">
          <progress value={step.done} max={step.all} />
          <p>
            {t("{done} of {count} pages", { done: step.done, count: step.all })}
          </p>
        </div>
      )}
      <Problem>{problem}</Problem>
      {text === "" && !problem && (
        <p role="status">{t("Every page already has its text.")}</p>
      )}
      {text && (
        <>
          <p role="status">
            {picture
              ? t("The text was read.")
              : t("The text is on the page. Save to keep it.")}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(text)
                  .then(() => setCopied(true))
              }
            >
              {copied ? t("Copied") : t("Copy the text")}
            </button>
            {made && done && (
              <button
                type="button"
                className="button"
                onClick={() => void done(made)}
              >
                {t("Make a PDF with its text")}
              </button>
            )}
          </div>
          <pre className="reader-words">{text}</pre>
        </>
      )}
    </>
  );
}
