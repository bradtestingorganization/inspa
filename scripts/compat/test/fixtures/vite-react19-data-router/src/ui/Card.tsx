import type { ReactNode } from "react";

export function Card({ children }: { children: ReactNode }) {
  return <div className="card rounded border border-slate-200 bg-white p-4">{children}</div>;
}

export function CardHeader({ children }: { children: ReactNode }) {
  return <div className="card-header mb-2 flex items-center justify-between">{children}</div>;
}

export function CardTitle({ children }: { children: ReactNode }) {
  return <div className="card-title font-medium">{children}</div>;
}
