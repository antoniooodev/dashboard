/** A share as an arc in the color around it, with its number inside. */
export function Ring({
  share,
  children,
}: {
  /** From 0 to 1. */
  share: number;
  children?: React.ReactNode;
}) {
  return (
    <span className="ring">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="43" />
        {share > 0 && (
          <circle
            cx="50"
            cy="50"
            r="43"
            pathLength={100}
            strokeDasharray={`${Math.min(1, share) * 100} 100`}
          />
        )}
      </svg>
      {children && <span>{children}</span>}
    </span>
  );
}
