"use client";
import type { ReactNode } from "react";

interface CardProps {
  mark: string;
  title: string;
  children?: ReactNode;
}

export function Card({ mark, title, children }: CardProps) {
  const label: string = title.toUpperCase();
  return (
    <section data-cmark={mark}>
      <h2>{label}</h2>
      {children}
    </section>
  );
}

export function Row({ mark, text }: { mark: string; text: string }) {
  return <div data-cmark={mark}>{text}</div>;
}

export function Wrapper({ label, children }: { label: ReactNode; children?: ReactNode }) {
  return (
    <div>
      {label}
      {children}
    </div>
  );
}
