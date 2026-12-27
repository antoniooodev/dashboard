"use client";

import { useEffect, useState } from "react";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import type { PageProps } from "./engine";
import { Tools, ToolGroup } from "./tools";

/** A picture. Without a zoom of its own, it fits the window. */
export default function ImagePage({ data, filename, engine }: PageProps) {
  const [address, setAddress] = useState("");
  const [zoom, setZoom] = useState(0);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const picture = new Blob([data]);
    const url = URL.createObjectURL(picture);
    setAddress(url);
    engine.current = {
      bytes: async () => new Uint8Array(data),
      pictures: async () => [{ page: 0, draw: async () => picture }],
    };
    return () => {
      engine.current = null;
      URL.revokeObjectURL(url);
    };
  }, [data, engine]);
  const step = (by: number) =>
    setZoom(Math.min(4, Math.max(0.25, (zoom || 1) * by)));
  return (
    <div className="reader-office">
      <Tools label={t("Tools of the picture")}>
        <ToolGroup>
          <IconButton
            icon="minus"
            label={t("Smaller")}
            onClick={() => step(0.8)}
          />
          <button
            type="button"
            className="reader-zoom link"
            onClick={() => setZoom(0)}
          >
            {zoom ? Math.round(zoom * 100) + "%" : t("Fits")}
          </button>
          <IconButton
            icon="plus"
            label={t("Larger")}
            onClick={() => step(1.25)}
          />
        </ToolGroup>
        <ToolGroup>
          <IconButton
            icon="rotate"
            label={t("Turn")}
            onClick={() => setTurn((turn + 90) % 360)}
          />
        </ToolGroup>
      </Tools>
      <div className="reader-scroll" data-kind="image">
        {address && (
          // The address is a local copy, which the image optimizer cannot read.
          <img
            src={address}
            alt={filename}
            data-fit={!zoom || undefined}
            style={{ zoom: zoom || undefined, rotate: turn + "deg" }}
          />
        )}
      </div>
    </div>
  );
}
