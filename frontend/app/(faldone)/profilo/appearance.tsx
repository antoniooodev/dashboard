import { useState } from "react";
import type { Overview } from "../../model";
import { type Message, msg, t } from "../../text";
import { chooseFirstScreen, firstScreen } from "../first-screen";
import { AreaSection } from "../places";
import { areaScreens } from "../rail";
import { chooseTheme, useThemeChoice, type ThemeChoice } from "../theme-choice";
import { useScreen } from "../workspace";

const themes: [ThemeChoice, Message][] = [
  ["light", msg("Light")],
  ["dark", msg("Dark")],
  ["system", msg("Same as the device")],
];

/** A small Forma: the menu on its ground and a sheet of paper. */
const Sample = ({ theme }: { theme: ThemeChoice }) => (
  <span className="theme-sample" data-sample={theme} aria-hidden="true">
    {(theme === "system" ? ["light", "dark"] : [theme]).map((half) => (
      <span key={half} data-half={half}>
        <i />
        <i />
        <i />
        <b>
          <i />
          <i />
          <i />
        </b>
      </span>
    ))}
  </span>
);

/** How Forma looks in this browser. Every choice applies at once. */
export function Appearance({
  place,
}: {
  place: { workspace: string; overview: Overview } | null;
}) {
  const { profile } = useScreen();
  const theme = useThemeChoice();
  const [first, setFirst] = useState(firstScreen);
  return (
    <AreaSection
      object="brush"
      title={t("Look")}
      summary={t("Only on this device. Every choice applies right away.")}
    >
      <section aria-labelledby="theme-title">
        <h2 id="theme-title">{t("Theme")}</h2>
        <div
          className="theme-choices"
          role="group"
          aria-labelledby="theme-title"
        >
          {themes.map(([choice, name]) => (
            <button
              key={choice}
              type="button"
              aria-pressed={choice === theme}
              onClick={() => chooseTheme(choice)}
            >
              <Sample theme={choice} />
              {t(name)}
            </button>
          ))}
        </div>
      </section>
      {place && (
        <section className="settings-card">
          <label className="field">
            {t("When Forma opens, show")}
            <select
              className="input"
              value={first}
              onChange={({ target }) => {
                chooseFirstScreen(target.value);
                setFirst(target.value);
              }}
            >
              {areaScreens(profile, place.workspace, place.overview).map(
                ({ screen, label }) => (
                  <option key={screen} value={screen}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </label>
        </section>
      )}
    </AreaSection>
  );
}
