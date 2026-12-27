import type { ReactNode } from "react";

/** The row of tools above a page. Arrow keys are left to its fields. */
export const Tools = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="reader-tools" role="group" aria-label={label}>
    {children}
  </div>
);

export const ToolGroup = ({ children }: { children: ReactNode }) => (
  <div className="reader-group">{children}</div>
);

export function Tool({
  label,
  pressed,
  disabled,
  run,
  children,
}: {
  label: string;
  /** Tools that turn something on and off say which it is. */
  pressed?: boolean;
  disabled?: boolean;
  run: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="square bare"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      // The words that are selected must stay selected.
      onMouseDown={(event) => event.preventDefault()}
      onClick={run}
    >
      {children}
    </button>
  );
}

/**
 * Gives a name in our language to controls that an engine draws without one,
 * now and when it draws them again. Returns how to stop.
 */
export function nameControls(
  host: ParentNode & Node,
  selector: string,
  nameOf: (control: Element, index: number) => string,
) {
  const name = () =>
    host.querySelectorAll(selector).forEach((control, index) => {
      const wanted = nameOf(control, index);
      if (control.getAttribute("aria-label") !== wanted)
        control.setAttribute("aria-label", wanted);
    });
  const watcher = new MutationObserver(name);
  watcher.observe(host, {
    childList: true,
    subtree: true,
    attributeFilter: ["aria-label"],
  });
  name();
  return () => watcher.disconnect();
}
