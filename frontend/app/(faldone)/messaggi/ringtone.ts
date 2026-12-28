import { useEffect } from "react";

/** Two soft notes, again and again. Sound needs no file and no network. */
const pause = 2_800;

/**
 * Plays while somebody calls. A browser that has seen no gesture on the page
 * keeps it silent, and the card on screen still says who calls.
 */
export function useRingtone(active: boolean, quiet = false) {
  useEffect(() => {
    if (!active || typeof AudioContext === "undefined") return;
    const audio = new AudioContext();
    const note = (frequency: number, after: number) => {
      const start = audio.currentTime + after;
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(quiet ? 0.03 : 0.12, start + 0.03);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.9);
      tone.connect(volume).connect(audio.destination);
      tone.start(start);
      tone.stop(start + 1);
    };
    const ring = () => {
      if (audio.state !== "running") return;
      note(587, 0);
      note(quiet ? 587 : 880, 0.24);
    };
    ring();
    const timer = setInterval(ring, pause);
    return () => {
      clearInterval(timer);
      void audio.close();
    };
  }, [active, quiet]);
}
