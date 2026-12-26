import { type Message, t } from "../text";
/** A reaction as an emoji. Its name reaches assistive technology. */
export const Emoji = ({
  reaction: [symbol, name],
}: {
  reaction: readonly [string, Message];
}) => (
  <>
    <span className="emoji" aria-hidden="true">
      {symbol}
    </span>
    <span className="visually-hidden">{t(name)}</span>
  </>
);
