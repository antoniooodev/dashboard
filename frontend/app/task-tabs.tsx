"use client";
import { useId, useRef, useState, type ReactNode } from "react";

/**
 * Tabs for the secondary sections of a task (comments, links, hours,
 * history). Only the active panel is mounted, so each section still loads
 * its data on demand, as the disclosures it replaces did.
 */
export function TaskTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: { id: string; label: string; render: () => ReactNode }[];
}) {
  const [active, setActive] = useState(tabs[0]?.id ?? "");
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const current = tabs.find((tab) => tab.id === active) ?? tabs[0];
  if (!current) return null;
  return (
    <section className="task-tabs">
      <div
        ref={list}
        role="tablist"
        aria-label={label}
        className="task-tablist"
        onKeyDown={(event) => {
          const index = tabs.findIndex((tab) => tab.id === current.id);
          const step =
            event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          event.preventDefault();
          const next = tabs[(index + step + tabs.length) % tabs.length];
          setActive(next.id);
          list.current
            ?.querySelector<HTMLButtonElement>(`[data-tab="${next.id}"]`)
            ?.focus();
        }}
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-tab={tab.id}
            id={id + tab.id}
            aria-selected={tab.id === current.id}
            aria-controls={id + tab.id + "-panel"}
            tabIndex={tab.id === current.id ? 0 : -1}
            onClick={() => setActive(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={id + current.id + "-panel"}
        aria-labelledby={id + current.id}
        className="task-tabpanel"
      >
        {current.render()}
      </div>
    </section>
  );
}
