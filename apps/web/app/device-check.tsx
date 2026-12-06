"use client";
import { useEffect, useRef, useState } from "react";
import { PopoverButton } from "./menu";

/**
 * Pre-join check: camera preview and a live microphone level, entirely
 * local. Nothing is sent anywhere, and the tracks stop when the panel closes.
 */
function Preview() {
  const video = useRef<HTMLVideoElement>(null);
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let audio: AudioContext | null = null;
    let cancelled = false;
    navigator.mediaDevices
      ?.getUserMedia({ audio: true, video: true })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = media;
        if (video.current) video.current.srcObject = media;
        audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 256;
        audio.createMediaStreamSource(media).connect(analyser);
        const samples = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteTimeDomainData(samples);
          let peak = 0;
          for (const value of samples)
            peak = Math.max(peak, Math.abs(value - 128));
          setLevel(Math.min(1, peak / 64));
          frame = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() =>
        setProblem(
          "Il browser non concede fotocamera o microfono. Controlla i permessi del sito.",
        ),
      );
    if (!navigator.mediaDevices)
      setProblem("Questo browser non offre l’accesso ai dispositivi.");
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void audio?.close();
    };
  }, []);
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
