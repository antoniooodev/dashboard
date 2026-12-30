import { isScreen } from "./screen-link";

const key = "first-screen";
export const boardScreen = "/settimana";
/** The screen that this browser opens first. */
export function firstScreen() {
  const saved = localStorage.getItem(key) ?? "";
  return isScreen(saved) ? saved : boardScreen;
}
export function chooseFirstScreen(screen: string) {
  if (screen === boardScreen) localStorage.removeItem(key);
  else localStorage.setItem(key, screen);
}
