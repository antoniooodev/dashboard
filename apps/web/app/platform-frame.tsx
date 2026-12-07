import { ShieldCheck } from "lucide-react";

/**
 * Shared frame for the platform governance routes. The banner keeps the
 * global context explicit so actions are never mistaken for workspace ones.
 */
export function PlatformFrame({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="platform-banner" role="note">
        <ShieldCheck size={14} aria-hidden="true" />
        <strong>Console di piattaforma</strong>
        <span>
          Operi fuori da ogni workspace. Le azioni sono registrate nell’audit
          globale.
        </span>
      </div>
      {children}
    </>
  );
}
