"use client";

import {
  ReactPptxViewer,
  type PptxViewerController,
} from "@extend-ai/react-pptx";
import "@extend-ai/react-pptx/styles.css";
import { useEffect, useRef, useState } from "react";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import type { PageProps } from "./engine";
import { nameControls, Tools, ToolGroup } from "./tools";

/** A presentation, to go through slide by slide. */
export default function SlidesPage({ data, failed }: PageProps) {
  const [viewer, setViewer] = useState<PptxViewerController>();
  const [slide, setSlide] = useState(0);
  const [count, setCount] = useState(0);
  const [zoom, setZoom] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    return nameControls(host.current, ".rpv-thumbnail", (_, index) =>
      t("Slide {number}", { number: index + 1 }),
    );
  }, []);
  const step = (by: number) => {
    const next = Math.min(
      300,
      Math.max(25, (viewer?.getResolvedZoom() ?? 100) * by),
    );
    setZoom(next);
    void viewer?.setZoom(next);
  };
  return (
    <div className="reader-office" ref={host}>
      <Tools label={t("Tools of the presentation")}>
        <ToolGroup>
          <IconButton
            icon="back"
            label={t("Slide before")}
            disabled={slide === 0}
            onClick={() => void viewer?.previous()}
          />
          <span className="reader-zoom" role="status">
            {count > 0 && `${slide + 1} / ${count}`}
          </span>
          <IconButton
            icon="forward"
            label={t("Next slide")}
            disabled={slide + 1 >= count}
            onClick={() => void viewer?.next()}
          />
        </ToolGroup>
        <ToolGroup>
          <IconButton
            icon="minus"
            label={t("Smaller")}
            onClick={() => step(0.8)}
          />
          <button
            type="button"
            className="reader-zoom link"
            onClick={() => {
              setZoom(0);
              void viewer?.setZoom("fit-page");
            }}
          >
            {zoom ? Math.round(zoom) + "%" : t("Fits")}
          </button>
          <IconButton
            icon="plus"
            label={t("Larger")}
            onClick={() => step(1.25)}
          />
        </ToolGroup>
      </Tools>
      <ReactPptxViewer
        className="reader-slides"
        source={data}
        showThumbnails
        showToolbar={false}
        defaultZoom="fit-page"
        height="100%"
        onReady={setViewer}
        onViewportReady={(viewport) => {
          // The keyboard scrolls a slide that is larger than the window.
          viewport.tabIndex = 0;
          viewport.setAttribute("role", "group");
          viewport.setAttribute("aria-label", t("Slide on screen"));
        }}
        onLoad={({ document }) => setCount(document.slides.length)}
        onSlideChange={setSlide}
        onError={failed}
      />
    </div>
  );
}
