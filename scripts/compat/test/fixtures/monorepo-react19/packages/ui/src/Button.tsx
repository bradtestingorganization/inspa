import type { ReactNode } from "react";

// The shared button. It does not pass its props on to the <button>: only what it names.
export function Button({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "strong" }) {
  return (
    <button type="button" className={`button button-${tone}`}>
      <span className="button-label">{children}</span>
    </button>
  );
}
