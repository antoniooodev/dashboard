/**
 * Forma mark: four basic shapes on a 2×2 grid (circle, square, quarter
 * circle and leaf). Colours follow the theme through the accent and text
 * tokens; the favicon in app/icon.svg carries fixed values.
 */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="logo-mark"
      width={size}
      height={size}
      viewBox="0 0 28 28"
      aria-hidden="true"
      focusable="false"
    >
      <circle className="logo-accent" cx="6.5" cy="6.5" r="6.5" />
      <rect className="logo-ink" x="15" width="13" height="13" rx="3.5" />
      <path className="logo-ink" d="M13 15V28A13 13 0 0 1 0 15Z" />
      <path
        className="logo-accent logo-soft"
        d="M15 28V21.5A6.5 6.5 0 0 1 21.5 15H28V21.5A6.5 6.5 0 0 1 21.5 28Z"
      />
    </svg>
  );
}

/** Mark and wordmark, as shown in the sidebar and on the entry screen. */
export function Brand({ children }: { children?: React.ReactNode }) {
  return (
    <div className="brand">
      <Logo />
      <span className="brand-name">forma</span>
      {children}
    </div>
  );
}
