const shapes = {
  chevronDown: ["0 0 12 8", "M1 1l5 5 5-5"],
  back: ["0 0 10 16", "M8 1L2 8l6 7"],
  forward: ["0 0 10 16", "M2 1l6 7-6 7"],
  close: ["0 0 18 18", "M2 2l14 14M16 2L2 16"],
  search: [
    "0 0 18 18",
    "M12 12l5 5M7.5 2a5.5 5.5 0 1 0 0 11 5.500 5.500 0 0 0 0-11z",
  ],
  vault: ["0 0 20 22", "M2 9h16v11H2zM5.500 9V6a4.500 4.500 0 0 1 9 0v3"],
} as const;

export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof shapes;
  size?: number;
}) {
  const [viewBox, path] = shapes[name];
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
    >
      <path d={path} />
    </svg>
  );
}
