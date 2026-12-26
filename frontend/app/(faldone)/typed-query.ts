import { useEffect, useRef, useState } from "react";

/** Keeps the typed text and applies it after a short pause. */
export function useTypedQuery(
  query: string,
  apply: (query: string) => void,
  pause = 250,
) {
  const [text, setText] = useState(query);
  const typed = useRef(query);
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  useEffect(() => {
    // Back and forward change the address, not the typed text.
    if (query !== typed.current) setText((typed.current = query));
  }, [query]);
  useEffect(() => {
    if (text.trim() === typed.current) return;
    const timer = setTimeout(() => {
      typed.current = text.trim();
      latest.current(typed.current);
    }, pause);
    return () => clearTimeout(timer);
  }, [text, pause]);
  return [text, setText] as const;
}
