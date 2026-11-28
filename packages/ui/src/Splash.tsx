/**
 * The splash (Ink v8): the chrome inspa wordmark on a near-black ground and "design in the real thing", for one beat
 * when a project opens (the prototype's splash). `leaving` fades it out and lifts it while the canvas arrives under
 * it; a press skips it. What is loading is said to a screen reader only.
 */
import { Wordmark } from "./Wordmark.js";

export function Splash({ label, leaving, onSkip }: { label: string; leaving?: boolean; onSkip?: () => void }) {
  return (
    <div className="ip-splash" role="status" data-testid="splash" data-leaving={leaving || undefined} onPointerDown={onSkip}>
      <div className="ip-splash-in">
        <Wordmark className="ip-splash-word" label="inspa" chrome />
        <p className="ip-splash-tag">design in the real thing</p>
      </div>
      <p className="ip-sr-only">{label}</p>
    </div>
  );
}
