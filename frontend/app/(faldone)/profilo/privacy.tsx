import { useEffect, useState } from "react";
import { type Message, msg, t } from "../../text";
import { EmblemObject, type Emblem } from "../art";
import { AreaSection } from "../places";
import { Problem } from "../sheet";

/** What the desktop application measures. A missing answer is unknown. */
export interface Protection {
  /** The workspace is on this computer, not on a server. */
  local: boolean;
  /** Requests to other computers that the application stopped. */
  refused: number;
  /** Screenshots and shared screens leave the window out. */
  hidden: boolean;
  disk?: boolean;
  folder?: boolean;
}
declare global {
  interface Window {
    /** Only the desktop application has it. */
    formaPrivacy?: {
      read: () => Promise<Protection>;
      hide: (on: boolean) => Promise<Protection>;
    };
  }
}

const promises: [Emblem, Message, Message][] = [
  [
    "sphere",
    msg("No trackers"),
    msg("No analytics, no ads and no code from other sites."),
  ],
  [
    "globe",
    msg("No address of yours"),
    msg(
      "For each sign-in Forma keeps the name of the browser and the time. It doesn’t keep your IP address.",
    ),
  ],
  [
    "moon",
    msg("Nobody sees when you’re here"),
    msg("In a chat you appear online only if you choose to show it there."),
  ],
  [
    "vault",
    msg("The vault opens only for you"),
    msg(
      "Your master password never leaves the vault’s page. Whoever runs Forma can’t open your vault.",
    ),
  ],
];

function Check({
  object,
  name,
  detail,
  good,
}: {
  object: Emblem;
  name: string;
  detail: string;
  good: boolean;
}) {
  return (
    <li>
      <EmblemObject name={object} />
      <div>
        <strong>{name}</strong>
        <span>{detail}</span>
      </div>
      <span className="protection" data-good={good}>
        {good ? t("Active::protection") : t("To fix")}
      </span>
    </li>
  );
}

/** What protects the reader right now, measured where it can be. */
export function Privacy({ openVersion }: { openVersion: () => void }) {
  const [state, setState] = useState<Protection | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    window.formaPrivacy?.read().then(setState, () => setFailed(true));
  }, []);
  const hide = (on: boolean) => {
    setFailed(false);
    // The switch moves at once, and goes back when the app refuses.
    setState((now) => now && { ...now, hidden: on });
    window.formaPrivacy?.hide(on).then(setState, () => {
      setFailed(true);
      setState((now) => now && { ...now, hidden: !on });
    });
  };
  return (
    <AreaSection
      object="umbrella"
      title={t("Privacy")}
      summary={t("What protects you, and what can leave this device")}
    >
      <Problem>{failed ? t("Couldn’t do it. Try again.") : ""}</Problem>
      <section aria-labelledby="checks-title">
        <h2 id="checks-title">{t("Checked now")}</h2>
        <ul className="settings-list">
          {state?.local ? (
            <Check
              good
              object="house"
              name={t("Everything stays on this computer")}
              detail={
                state.refused
                  ? t(
                      "The workspace can’t reach the Internet. Requests stopped since Forma opened: {count}.",
                      { count: state.refused },
                    )
                  : t(
                      "The workspace can’t reach the Internet, and nothing has tried.",
                    )
              }
            />
          ) : (
            <Check
              good={isSecureContext}
              object="house"
              name={t("Protected connection")}
              detail={
                isSecureContext
                  ? t("Nobody on the way can read what you send or receive.")
                  : t(
                      "This address isn’t encrypted. Ask the people who run Forma for an https address.",
                    )
              }
            />
          )}
          {state?.local && state.folder !== undefined && (
            <Check
              good={state.folder}
              object="box"
              name={t("Your data, closed to the others")}
              detail={
                state.folder
                  ? t("Other accounts of this computer can’t open it.")
                  : t("Other accounts of this computer can open its folder.")
              }
            />
          )}
          {state?.local && state.disk !== undefined && (
            <Check
              good={state.disk}
              object="key"
              name={t("Encrypted disk")}
              detail={
                state.disk
                  ? t(
                      "FileVault is on: whoever takes this Mac can’t read your data.",
                    )
                  : t(
                      "Turn on FileVault in System Settings, under Privacy & Security. Without it, whoever takes this Mac can read your data, except the vault.",
                    )
              }
            />
          )}
        </ul>
      </section>
      {state && (
        <section className="settings-card">
          <label className="check">
            <input
              type="checkbox"
              role="switch"
              checked={state.hidden}
              onChange={({ target }) => hide(target.checked)}
            />
            <span>
              {t("Hide Forma from screenshots")}
              <span className="quiet">
                {t(
                  "The screenshots of this computer leave out the window of Forma. Some newer recording and video call apps can still show it.",
                )}
              </span>
            </span>
          </label>
        </section>
      )}
      {state?.local && (
        <section aria-labelledby="leaves-title">
          <h2 id="leaves-title">{t("What can leave this computer")}</h2>
          <ul className="settings-list">
            <li>
              <EmblemObject name="rocket" />
              <div>
                <strong>{t("The search for updates")}</strong>
                <span>
                  {t(
                    "It asks GitHub for new versions with your GitHub account, so GitHub sees the request. It sends nothing of your work. You can turn it off.",
                  )}
                </span>
              </div>
              <button type="button" className="button" onClick={openVersion}>
                {t("Updates::settings")}
              </button>
            </li>
          </ul>
        </section>
      )}
      <section aria-labelledby="always-title">
        <h2 id="always-title">{t("Always")}</h2>
        <ul className="settings-list">
          {promises.map(([object, name, detail]) => (
            <li key={object}>
              <EmblemObject name={object} />
              <div>
                <strong>{t(name)}</strong>
                <span>{t(detail)}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </AreaSection>
  );
}
