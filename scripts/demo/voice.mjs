// Lets the simulated colleague take part in a call: a hidden page joins the
// room with a drawn face, and the voice of the system reads one greeting.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

const library =
  "frontend/node_modules/livekit-client/dist/livekit-client.umd.js";
const voices = {
  en: "Samantha",
  it: "Alice",
  es: "Mónica",
  fr: "Thomas",
  de: "Anna",
};
/** Nobody keeps a forgotten call open. */
const longest = 120_000;

/** The greeting as sound, or nothing where the system has no voice. */
async function greeting(text, language) {
  const folder = await mkdtemp(join(tmpdir(), "forma-voice-"));
  const file = join(folder, "greeting.wav");
  try {
    await promisify(execFile)(
      "say",
      ["-v", voices[language], "-o", file, "--data-format=LEI16@22050", text],
      { timeout: 15_000 },
    );
    return (await readFile(file)).toString("base64");
  } catch {
    return null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Runs in the page of the hidden browser. Ends when nobody else is left. */
async function takePart({ url, token, video, initials, sound }) {
  const { Room, RoomEvent, Track } = window.LivekitClient;
  const room = new Room({ singlePeerConnection: false });
  const over = new Promise((resolve) => {
    room.on(RoomEvent.Disconnected, resolve);
    room.on(RoomEvent.ParticipantDisconnected, () => {
      if (!room.remoteParticipants.size) resolve();
    });
  });
  await room.connect(url, token);

  const audio = new AudioContext();
  const output = audio.createMediaStreamDestination();
  const level = audio.createAnalyser();
  level.connect(output);
  await room.localParticipant.publishTrack(output.stream.getAudioTracks()[0], {
    source: Track.Source.Microphone,
  });
  if (video) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 480;
    const paper = canvas.getContext("2d");
    const samples = new Uint8Array(level.fftSize);
    // The circle grows with the voice.
    setInterval(() => {
      level.getByteTimeDomainData(samples);
      const loud = Math.max(...samples) / 128 - 1;
      const circle = (radius, color) => {
        paper.fillStyle = color;
        paper.beginPath();
        paper.arc(240, 240, radius, 0, Math.PI * 2);
        paper.fill();
      };
      paper.fillStyle = "#1a1c20";
      paper.fillRect(0, 0, 480, 480);
      circle(118 + 6 * Math.sin(Date.now() / 700) + loud * 70, "#2c2f36");
      circle(104, "#ececea");
      paper.fillStyle = "#1a1c20";
      paper.font = "600 76px sans-serif";
      paper.textAlign = "center";
      paper.textBaseline = "middle";
      paper.fillText(initials, 240, 246);
    }, 66);
    await room.localParticipant.publishTrack(
      canvas.captureStream(15).getVideoTracks()[0],
      { source: Track.Source.Camera },
    );
  }
  if (!room.remoteParticipants.size)
    await Promise.race([
      over,
      new Promise((resolve) =>
        room.once(RoomEvent.ParticipantConnected, resolve),
      ),
    ]);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  if (sound) {
    const bytes = Uint8Array.from(atob(sound), (one) => one.charCodeAt(0));
    const source = audio.createBufferSource();
    source.buffer = await audio.decodeAudioData(bytes.buffer);
    source.connect(level);
    source.start();
  } else
    for (const [index, pitch] of [440, 554, 659].entries()) {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      volume.gain.value = 0.1;
      tone.frequency.value = pitch;
      tone.connect(volume).connect(level);
      tone.start(audio.currentTime + index * 0.35);
      tone.stop(audio.currentTime + index * 0.35 + 0.3);
    }
  await over;
}

/** In the desktop app a hidden window takes part. The app opens and closes it. */
async function speakInApp(call) {
  const id = randomUUID();
  const closing = new AbortController();
  const over = new Promise((resolve, reject) => {
    const listen = (message) => {
      if (message?.type !== "voice-over" || message.id !== id) return;
      process.off("message", listen);
      if (message.failed) reject(new Error("The window did not join."));
      else resolve();
    };
    process.on("message", listen);
  });
  process.send({
    type: "voice",
    id,
    session: call.session,
    script: `(${takePart})(${JSON.stringify(call.part)})`,
  });
  await Promise.race([
    over,
    wait(longest, undefined, { ref: false, signal: closing.signal }),
  ]).finally(() => closing.abort());
}

/**
 * Joins the room of the grant until the others leave. Rejects where there is no
 * browser to do it, so the caller can decline instead.
 */
export async function speakIn(grant, { origin, token, video, text, language }) {
  const part = (sound) => ({
    url: grant.url,
    token: grant.token,
    video,
    initials: "GR",
    sound,
  });
  if (process.send)
    return speakInApp({
      session: token,
      part: part(await greeting(text, language)),
    });
  const { chromium } = await import("playwright");
  const [sound, browser] = await Promise.all([
    greeting(text, language),
    chromium.launch({
      args: ["--autoplay-policy=no-user-gesture-required"],
      // The colleague stops at once, and the browser closes with its pipe.
      handleSIGTERM: false,
      handleSIGHUP: false,
    }),
  ]);
  try {
    const context = await browser.newContext({ bypassCSP: true });
    await context.addCookies([
      { name: "forma_session", value: token, url: origin },
    ]);
    const page = await context.newPage();
    // A plain answer of the same origin, as the media service expects.
    await page.goto(origin + "/api/v1/auth/mode");
    await page.addScriptTag({ path: library });
    await Promise.race([
      page.evaluate(takePart, part(sound)),
      wait(longest, undefined, { ref: false }),
    ]);
  } finally {
    await browser.close();
  }
}
