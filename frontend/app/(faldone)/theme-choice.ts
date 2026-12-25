import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const changed = "theme-choice";
const system = () => matchMedia("(prefers-color-scheme: dark)");

function stored(): ThemeChoice {
  const value = localStorage.getItem("theme");
  return value === "light" || value === "dark" ? value : "system";
}
const isDark = () => document.documentElement.dataset.theme === "dark";

function apply() {
  const choice = stored();
  const dark = choice === "system" ? system().matches : choice === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  window.dispatchEvent(new Event(changed));
}

export function chooseTheme(choice: ThemeChoice) {
  if (choice === "system") localStorage.removeItem("theme");
  else localStorage.setItem("theme", choice);
  apply();
}

function subscribe(update: () => void) {
  const device = system();
  // Another tab, or the device itself, can change the theme.
  window.addEventListener("storage", apply);
  device.addEventListener("change", apply);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener("storage", apply);
    device.removeEventListener("change", apply);
    window.removeEventListener(changed, update);
  };
}

export const useThemeChoice = () =>
  useSyncExternalStore(subscribe, stored, () => "system" as const);
export const useDark = () =>
  useSyncExternalStore(subscribe, isDark, () => false);
