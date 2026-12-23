"use client";
import { PopoverButton } from "./menu";
import { useDevicePreview } from "./use-device-preview";

function Preview() {
  const { video, level, problem } = useDevicePreview();
  return (
    <div className="device-check">
      <video
        ref={video}
        autoPlay
        muted
        playsInline
        aria-label="Anteprima fotocamera"
      />
      {problem ? (
        <p role="alert">{problem}</p>
      ) : (
        <div className="device-meter">
          <span>Microfono</span>
          <span
            className="device-meter-bar"
            role="meter"
            aria-label="Livello del microfono"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
          >
            <i style={{ width: level * 100 + "%" }} />
          </span>
        </div>
      )}
      <p className="device-note">
        Solo un controllo locale: l’anteprima non viene inviata a nessuno.
      </p>
    </div>
  );
}

export function DeviceCheck() {
  return (
    <PopoverButton
      label="Prova audio e video"
      className="secondary"
      placement="bottom-start"
      panelClassName="device-check-panel"
      content={() => <Preview />}
    >
      Prova audio e video
    </PopoverButton>
  );
}
