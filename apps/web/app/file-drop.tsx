"use client";
import { useId, useRef, useState } from "react";
import { Upload } from "lucide-react";

/**
 * Drop zone for uploads. The native file input stays in the markup with its
 * full label, so keyboard and assistive technology use the system picker;
 * the visible zone also accepts files dragged onto it.
 */
export function FileDrop({
  label,
  accept,
  constraints,
  disabled,
  multiple = true,
  compact = false,
  onFiles,
}: {
  /** Accessible label of the native input. */
  label: string;
  accept: string;
  /** Visible line that states types and size before selection. */
  constraints: string;
  disabled?: boolean;
  multiple?: boolean;
  compact?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  return (
    <div
      className={
        "file-drop" + (over ? " over" : "") + (compact ? " compact" : "")
      }
      data-disabled={disabled || undefined}
      onDragEnter={(event) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      }}
      onDrop={(event) => {
        if (disabled) return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
    >
      <span className="file-drop-icon" aria-hidden="true">
        <Upload size={18} />
      </span>
      <span className="file-drop-text">
        <span>
          {over ? "Rilascia per caricare" : "Trascina qui i file oppure "}
          {!over && (
            <label htmlFor={id} className="file-drop-pick">
              scegli dal computer
            </label>
          )}
        </span>
        <small>{constraints}</small>
      </span>
      <input
        ref={input}
        id={id}
        className="visually-hidden"
        type="file"
        aria-label={label}
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}
