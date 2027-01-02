import { useState } from "react";
import { dateFormat, type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { useMoment } from "../piattaforma/parts";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { useUpdates, type UpdateState } from "../updates";
import { releases } from "./releases";

const version = process.env.FORMA_VERSION ?? "";
const states: Partial<Record<UpdateState["phase"], Message>> = {
  idle: msg("Forma looks for updates when it opens."),
  checking: msg("Looking for a new version…"),
  current: msg("You have the latest version."),
  failed: msg(
    "Couldn’t complete the update. Check the Internet connection, then try again.",
  ),
  "signed-out": msg(
    "The versions are private. Install GitHub CLI, run “gh auth login” in the Terminal, then look again.",
  ),
  misplaced: msg("Move Forma to the Applications folder to update it."),
  unavailable: msg("Updates aren’t available for this installation."),
};

function stateText({ phase, next = "", progress, automatic }: UpdateState) {
  if (phase === "downloading")
    return progress === undefined
      ? t("Forma {next} is arriving. You can keep working.", { next })
      : t("Forma {next} is arriving: {percent}%. You can keep working.", {
          next,
          percent: Math.floor(progress * 100),
        });
  if (phase === "ready")
    return automatic
      ? t("Forma {next} is ready. It opens the next time, or right now.", {
          next,
        })
      : t("Forma {next} is ready to install.", { next });
  return t(states[phase]!);
}

/** The version in use, how it changes and what each one brought. */
export function Version() {
  const updates = useUpdates();
  const moment = useMoment();
  const [failed, setFailed] = useState(false);
  const act = (work: Promise<void> | undefined) => {
    setFailed(false);
    work?.catch(() => setFailed(true));
  };
  const day = dateFormat({ dateStyle: "long", timeZone: "UTC" });
  const phase = updates?.phase;
  const busy = phase === "checking" || phase === "downloading";
  return (
    <AreaSection
      reading
      object="settings"
      title={t("Version and updates")}
      summary={t("Which Forma you use, and what changed")}
    >
      <section className="version-now night" aria-label={t("This version")}>
        <AreaObject
          name="settings"
          tone={phase === "ready" ? "green" : undefined}
        />
        <div>
          <p className="version-number">
            Forma <strong>{updates?.version ?? version}</strong>
          </p>
          <p role="status">
            {updates
              ? stateText(updates)
              : t(
                  "You’re using Forma in the browser. Whoever runs this server updates it for everyone.",
                )}
          </p>
          {phase === "downloading" && (
            <progress
              aria-label={t("Download")}
              max={1}
              value={updates?.progress}
            />
          )}
          {updates?.checkedAt && !busy && (
            <p className="quiet">
              {t("Last check: {moment}", {
                moment: moment(updates.checkedAt),
              })}
            </p>
          )}
        </div>
        {phase === "ready" ? (
          <button
            type="button"
            className="button primary"
            onClick={() => act(window.formaUpdates?.install())}
          >
            {t("Restart and update")}
          </button>
        ) : (
          updates &&
          phase !== "unavailable" &&
          phase !== "misplaced" && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => act(window.formaUpdates?.check())}
            >
              {t("Look for updates")}
            </button>
          )
        )}
      </section>
      <Problem>{failed ? t("Couldn’t do it. Try again.") : ""}</Problem>
      {updates && phase !== "unavailable" && (
        <section className="settings-card">
          <label className="check">
            <input
              type="checkbox"
              role="switch"
              checked={updates.automatic}
              onChange={({ target }) =>
                act(window.formaUpdates?.automatic(target.checked))
              }
            />
            <span>
              {t("Update by itself")}
              <span className="quiet">
                {t(
                  "New versions arrive while you work. Forma installs them when it closes or opens, without asking.",
                )}
              </span>
            </span>
          </label>
        </section>
      )}
      <section aria-labelledby="news-title">
        <h2 id="news-title">{t("What’s new")}</h2>
        <ol className="releases">
          {releases.map((release) => (
            <li key={release.version}>
              <div>
                <strong>{release.version}</strong>
                <time dateTime={release.day}>
                  {day.format(new Date(release.day + "T00:00:00Z"))}
                </time>
              </div>
              <ul>
                {release.news.map((item) => (
                  <li key={String(item)}>{t(item)}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>
    </AreaSection>
  );
}
