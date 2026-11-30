/**
 * CM-3d dictation: the browser's speech recognition types into the input. Words still being heard come back as
 * `heard` (shown grey); a settled phrase goes into the text through `append` (ink). It never sends.
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface Rec {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
type Ctor = new () => Rec;

const ctor = (): Ctor | undefined => {
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export function useDictation(append: (words: string) => void) {
  const rec = useRef<Rec | null>(null);
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState("");
  const supported = typeof window !== "undefined" && !!ctor();
  const stop = useCallback(() => rec.current?.stop(), []);
  useEffect(() => () => rec.current?.stop(), []);
  const toggle = useCallback(() => {
    if (rec.current) return stop();
    const C = ctor();
    if (!C) return;
    const r = new C();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || "en-US";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        const t = res[0]?.transcript ?? "";
        if (res.isFinal) append(t.trim());
        else interim += t;
      }
      setHeard(interim);
    };
    const done = () => {
      rec.current = null;
      setOn(false);
      setHeard("");
    };
    r.onend = done;
    r.onerror = done;
    rec.current = r;
    setOn(true);
    try {
      r.start();
    } catch {
      done();
    }
  }, [append, stop]);
  return { supported, on, heard, toggle };
}
