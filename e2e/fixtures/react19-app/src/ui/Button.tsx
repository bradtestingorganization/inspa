import type { ReactNode } from "react";

export function Button({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} style={{ padding: "8px 12px" }}>
      {children}
    </button>
  );
}
