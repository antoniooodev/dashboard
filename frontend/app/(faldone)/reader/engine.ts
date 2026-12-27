import type { RefObject } from "react";

/** What every page of the reader tells the window around it. */
export interface Engine {
  /** The file as it is now, with every change. */
  bytes: () => Promise<Uint8Array>;
  /** The pages as pictures, for the recognition of text. */
  pictures?: () => Promise<PagePicture[]>;
  print?: () => void;
  /** Shows the signatures, to draw one or put it on the page. */
  sign?: () => void;
}
export interface PagePicture {
  /** Counted from zero. */
  page: number;
  /** Pages that already hold text are left as they are. */
  draw: () => Promise<Blob>;
}
export interface PageProps {
  data: ArrayBuffer;
  filename: string;
  editable: boolean;
  engine: RefObject<Engine | null>;
  changed: () => void;
  failed: () => void;
  /** The first page is a picture, without words to select. */
  scanned?: () => void;
}
