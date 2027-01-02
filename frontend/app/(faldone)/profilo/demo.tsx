import { useEffect, useState } from "react";
import { t } from "../../text";
import { AreaSection } from "../places";
import { Problem } from "../sheet";

interface Demo {
  /** The workspace is on this computer, not on a server. */
  local: boolean;
  /** The simulated colleague takes part in the workspace. */
  welcome: boolean;
}
declare global {
  interface Window {
    /** Only the desktop application has it. */
    formaDemo?: {
      read: () => Promise<Demo>;
      welcome: (on: boolean) => Promise<Demo>;
    };
  }
}

/** Null where there is no simulated colleague to switch off. */
export function useDemo() {
  const [demo, setDemo] = useState<Demo | null>(null);
  useEffect(() => {
    window.formaDemo?.read().then(
      (state) => setDemo(state.local ? state : null),
      () => undefined,
    );
  }, []);
  return [demo, setDemo] as const;
}

export function DemoSection({
  demo,
  change,
}: {
  demo: Demo;
  change: (demo: Demo) => void;
}) {
  const [failed, setFailed] = useState(false);
  const welcome = (on: boolean) => {
    setFailed(false);
    // The switch moves at once, and goes back when the app refuses.
    change({ ...demo, welcome: on });
    window.formaDemo?.welcome(on).then(change, () => {
      setFailed(true);
      change(demo);
    });
  };
  return (
    <AreaSection
      object="messages"
      title={t("Demo")}
      summary={t("Somebody to write to and call, while you’re here alone")}
    >
      <Problem>{failed ? t("Couldn’t do it. Try again.") : ""}</Problem>
      <section className="settings-card">
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={demo.welcome}
            onChange={({ target }) => welcome(target.checked)}
          />
          <span>
            {t("Giulia, a simulated colleague")}
            <span className="quiet">
              {t(
                "Giulia writes to you, answers your messages and takes your calls. It’s a program on this computer: nothing leaves it. If you turn it off, Giulia leaves the workspace and your chats stay.",
              )}
            </span>
          </span>
        </label>
      </section>
      <p className="quiet">
        {t(
          "To write to other people and call them, Forma needs a server that everyone can reach.",
        )}
      </p>
    </AreaSection>
  );
}
