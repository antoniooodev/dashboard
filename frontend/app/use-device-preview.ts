import { useEffect, useRef, useState } from "react";
import { t } from "./text";

/**
 * Pre-join check: camera preview and a live microphone level, entirely
 * local. Nothing is sent anywhere, and the tracks stop on unmount.
 */
export function useDevicePreview() {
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
          t(
            "The browser doesn’t give access to the camera or microphone. Check the permissions of the site.",
          ),
        ),
      );
    if (!navigator.mediaDevices)
      setProblem(t("This browser doesn’t offer access to devices."));
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void audio?.close();
    };
  }, []);

  return { video, level, problem };
}
