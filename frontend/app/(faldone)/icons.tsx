const shapes = {
  chevronDown: "M5 8l5 5 5-5",
  back: "M12 5l-5 5 5 5",
  forward: "M8 5l5 5-5 5",
  plus: "M10 4v12M4 10h12",
  minus: "M4 10h12",
  star: "M10 3l2.1 4.4 4.9.6-3.6 3.3.9 4.8L10 13.8l-4.3 2.3.9-4.8L3 8l4.9-.6z",
  filter: "M3.5 6h13M6 10h8M8.5 14h3",
  close: "M5 5l10 10M15 5L5 15",
  check: "M4.5 10.5l3.5 3.5 7.5-8",
  expand: "M11.5 3.5h5v5M16.5 3.5L11 9M8.5 16.5h-5v-5M3.5 16.5L9 11",
  search: "M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM13 13l4 4",
  more: "M4.5 10h.01M10 10h.01M15.5 10h.01",
  vault: "M5 9.5h10v7H5zM7 9.5V6.5a3 3 0 0 1 6 0v3",
  sun: "M10 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM10 2v1.5M10 16.5V18M2 10h1.5M16.5 10H18M4.3 4.3l1 1M14.7 14.7l1 1M4.3 15.7l1-1M14.7 5.3l1-1",
  moon: "M16 12.2A6.7 6.7 0 0 1 7.8 4a6.7 6.7 0 1 0 8.2 8.2z",
  microphone:
    "M10 2.5a2.5 2.5 0 0 0-2.5 2.5v4.5a2.5 2.5 0 0 0 5 0V5A2.5 2.5 0 0 0 10 2.5zM4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v3",
  microphoneOff:
    "M7.5 7v2.5a2.5 2.5 0 0 0 4 2M12.5 8V5a2.5 2.5 0 0 0-4.6-1.3M4.5 9.5a5.5 5.5 0 0 0 8.5 4.6M10 15v3M3 3l14 14",
  camera: "M2.5 5.5h9.5v9H2.5zM12 9l5.5-3v8L12 11",
  cameraOff: "M7 5.5h5V9l5.5-3v8M10.5 14.5h-8v-9M3 3l14 14",
  screen: "M2.5 4h15v10h-15zM7 17h6",
  options: "M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4",
  task: "M4 4h12v12H4zM7 10l2.2 2.2L13 8",
  remove: "M4 6h12M8 6V4h4v2M6 6l.8 10.5h6.4L14 6",
  folder: "M3 5.5h5l1.5 2H17v8H3z",
  upload: "M10 14V4M5 9l5-5 5 5M4 17h12",
  download: "M10 4v10M5 9.5l5 5 5-5M4 17h12",
  send: "M10 16V4M5 9l5-5 5 5",
  clip: "M15 9l-5.5 5.5a3 3 0 0 1-4.3-4.3L11 4.5a2 2 0 0 1 2.9 2.9L8.3 13",
  link: "M8 12l4-4M8.5 7.5L10 6a3 3 0 0 1 4.2 4.2l-1.5 1.5M11.5 12.5L10 14a3 3 0 0 1-4.2-4.2l1.5-1.5",
  copy: "M7.5 7.5H16V16H7.5zM4 12.5V4h8.5",
  clock: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6v4l3 2",
  edit: "M4 16l1-4 8.5-8.5 3 3L8 15z",
  swap: "M4 7h11M12 4l3 3-3 3M16 13H5M8 10l-3 3 3 3",
  scan: "M3 7V4h3M14 4h3v3M17 13v3h-3M6 16H3v-3M6 7.5v5M9 7.5v5M11 7.5v5M14 7.5v5",
  box: "M3.5 6.5L10 3l6.5 3.5v7L10 17l-6.5-3.5zM3.5 6.5L10 10l6.5-3.5M10 10v7",
  print: "M6 8V3.5h8V8M6 14H3.5V8h13v6H14M6 12h8v4.5H6z",
  undo: "M4.5 7.5H12a4 4 0 0 1 0 8H7M7.5 4.5l-3 3 3 3",
  reply: "M8 5L3.5 9.5 8 14M3.5 9.5H11a5.5 5.5 0 0 1 5.5 5.5v.5",
  pin: "M7.5 3.5h5M8.5 3.5v5L5.5 12h9l-3-3.5v-5M10 12v5",
  at: "M12.8 10a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0zM12.8 7.2v3.6a1.9 1.9 0 0 0 3.7 0V10a6.5 6.5 0 1 0-2.6 5.2",
  comment: "M3.5 4.5h13v9H10l-3.5 3v-3h-3z",
  people:
    "M7.5 9.5a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6zM2.5 16.5a5 5 0 0 1 10 0M13 4.2a2.8 2.8 0 0 1 0 5.2M14.5 12a5 5 0 0 1 3 4.5",
  grip: "M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01",
  bullets: "M8 5.5h9M8 10h9M8 14.5h9M3.8 5.5h.01M3.8 10h.01M3.8 14.5h.01",
  numbers:
    "M9 5.5h8M9 10h8M9 14.5h8M3 4.2l1.4-.7v4M3 12.3c1-.9 2.6-.6 2.3.6-.2.8-1.5 1.5-2.3 2.6h2.5",
  checks: "M3 5.5l1.3 1.3L7 4M10 5.5h7M3 13.5l1.3 1.3L7 12M10 13.5h7",
  quote:
    "M4 14V9.5a3 3 0 0 1 3-3M4 10.5h3.5V14H4zM11.5 14V9.5a3 3 0 0 1 3-3M11.5 10.5H15V14h-3.5z",
  code: "M7 5.5L2.5 10 7 14.5M13 5.5l4.5 4.5-4.5 4.5",
  table: "M3 4h14v12H3zM3 8h14M3 12h14M8.5 4v12",
  rule: "M3 10h14M6 5.5h8M6 14.5h8",
  redo: "M15.5 7.5H8a4 4 0 0 0 0 8h5M12.5 4.5l3 3-3 3",
  rotate: "M15.5 10a5.5 5.5 0 1 1-1.8-4.1L16 8M16 4v4h-4",
  pointer: "M5 3.5l10.5 5-4.4 1.8L9 15z",
  text: "M4.5 6V4h11v2M10 4v12M7.5 16h5",
  highlight: "M7 12.5L14 4l3 2.5-7 8.5H7zM4 17.5h12",
  pen: "M3.5 14c3-8 6-9.5 6-6s-3 6-1.5 6 2.5-4 4-4 0 4 1.5 4 2-1 3-2",
  picture: "M3 4.5h14v11H3zM3 13l4-4 3.5 3.5L13 10l4 3.5M12.5 7.5h.01",
  sign: "M3 16.5h14M5 12.5l1-3.5 6.5-6 2.5 2.5L8.5 11.5z",
  up: "M10 16V4M5 9l5-5 5 5",
  down: "M10 4v12M5 11l5 5 5-5",
  globe:
    "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM3 10h14M10 3c2.4 2 3.5 4.4 3.5 7s-1.1 5-3.5 7c-2.4-2-3.5-4.4-3.5-7S7.6 5 10 3z",
  hand: "M4 12h4l3 2h5M4 16h9l4-3M7 9V4h6v5z",
} as const;
export type IconName = keyof typeof shapes;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" || name === "grip" ? 3 : 1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={shapes[name]} />
    </svg>
  );
}
