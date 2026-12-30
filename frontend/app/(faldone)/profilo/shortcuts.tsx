import { Fragment } from "react";
import { type Message, msg, t } from "../../text";
import { AreaSection } from "../places";

/** "Mod" is Command on a Mac and Control elsewhere. */
const groups: [Message, [string, Message][]][] = [
  [
    msg("Everywhere"),
    [
      ["Mod K", msg("Search")],
      ["Esc", msg("Close the window on top")],
    ],
  ],
  [
    msg("Board"),
    [
      ["Tab", msg("Add a task below")],
      ["Enter", msg("Add a task beside")],
      ["Space", msg("Complete or reopen")],
      ["F", msg("Look at one branch only")],
    ],
  ],
  [
    msg("Documents"),
    [
      ["Alt N", msg("New folder")],
      ["F2", msg("Rename")],
      ["Mod A", msg("Select everything")],
      ["Mod Backspace", msg("Move to the trash")],
      ["Mod ArrowUp", msg("Go to the folder above")],
    ],
  ],
  [
    msg("Notes"),
    [
      ["/", msg("Insert a block")],
      ["Mod K", msg("Add a link")],
      ["Mod Enter", msg("Tick an item of a list")],
    ],
  ],
  [
    msg("Messages"),
    [
      ["Enter", msg("Send")],
      ["Shift Enter", msg("New line")],
      ["ArrowUp", msg("Change your last message")],
      ["@", msg("Mention someone")],
    ],
  ],
];
const mac: Record<string, string> = {
  Mod: "⌘",
  Alt: "⌥",
  Shift: "⇧",
  Backspace: "⌫",
  Enter: "↩",
  ArrowUp: "↑",
};
const others: Record<string, string> = { Mod: "Ctrl", ArrowUp: "↑" };

export function Shortcuts() {
  const names: Record<string, string> = {
    ...(/Mac|iP(hone|ad)/.test(navigator.userAgent) ? mac : others),
    Space: t("Space::key"),
  };
  return (
    <AreaSection
      cards
      object="bolt"
      title={t("Keyboard shortcuts")}
      summary={t("What the keys do in each area")}
      reading
    >
      {groups.map(([area, keys]) => (
        <section key={t(area)} aria-label={t(area)}>
          <h2>{t(area)}</h2>
          <dl className="shortcuts">
            {keys.map(([combination, effect]) => (
              <div key={combination}>
                <dt>{t(effect)}</dt>
                <dd>
                  {combination.split(" ").map((key) => (
                    <Fragment key={key}>
                      <kbd>{names[key] ?? key}</kbd>{" "}
                    </Fragment>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </AreaSection>
  );
}
