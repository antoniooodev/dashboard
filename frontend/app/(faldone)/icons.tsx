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
  microphone: [
    "0 0 18 24",
    "M9 1.500a3.500 3.500 0 0 0-3.500 3.500v5a3.500 3.500 0 0 0 7 0V5A3.500 3.500 0 0 0 9 1.500zM1.500 11a7.500 7.500 0 0 0 15 0M9 18.500V23",
  ],
  microphoneOff: [
    "0 0 18 24",
    "M9 1.500a3.500 3.500 0 0 0-3.500 3.500v5a3.500 3.500 0 0 0 7 0V5A3.500 3.500 0 0 0 9 1.500zM1.500 11a7.500 7.500 0 0 0 15 0M9 18.500V23M1 2l16 20",
  ],
  camera: ["0 0 21 16", "M1.500 1.500h12v13h-12zM13.500 6l6-3.500v11l-6-3.500"],
  cameraOff: [
    "0 0 21 16",
    "M1.500 1.500h12v13h-12zM13.500 6l6-3.500v11l-6-3.500M1 15L18 1",
  ],
  screen: ["0 0 24 20", "M1.500 1.500h21v13h-21zM7 18.500h10"],
  options: ["0 0 20 16", "M0 4h11M17 4h3M0 12h3M9 12h11M14 1v6M6 9v6"],
  task: ["0 0 18 18", "M1.500 1.500h15v15h-15zM5 9l3 3 5-6"],
  remove: ["0 0 18 20", "M1 4.500h16M6 4V1.500h6V4M3 4.500l1 14h10l1-14"],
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
