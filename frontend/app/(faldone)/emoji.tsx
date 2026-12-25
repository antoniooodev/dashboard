/** A reaction as an emoji. Its name reaches assistive technology. */
export const Emoji = ({
  reaction: [symbol, name],
}: {
  reaction: readonly [string, string];
}) => (
  <>
    <span className="emoji" aria-hidden="true">
      {symbol}
    </span>
    <span className="visually-hidden">{name}</span>
  </>
);
