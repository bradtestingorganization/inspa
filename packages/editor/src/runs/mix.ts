/**
 * E11 RN-8 Mix sections: the designer ticks options for Mix, then the sections of each to keep. Pure helpers for the
 * options card: which sections go to the combine request, and which ticked sections of two options change the same
 * part (flagged, not blocked: the agent combines them, as the server's `combineConflicts` says).
 */
import type { RunOption, RunOptionSection } from "./store.js";

/** Sections left out of the Mix, by option id (every section is in until unticked). */
export type MixOff = Readonly<Record<string, readonly string[]>>;

/** The sections of option `o` that go into the Mix. */
export function mixSections(o: RunOption, off: MixOff): RunOptionSection[] {
  const out = new Set(off[o.id] ?? []);
  return (o.sections ?? []).filter((s) => !out.has(s.key));
}

/**
 * The options that count for the Mix, in card order: ticked, still on the card, not failed, and with at least one
 * section left in (an option the host gave no sections counts whole).
 */
export function mixedOptions(items: readonly RunOption[], ticked: readonly string[], off: MixOff): RunOption[] {
  return items.filter((i) => ticked.includes(i.id) && !i.failed && (!i.sections?.length || mixSections(i, off).length > 0));
}

/** The section keys to send per option, only for options where some section was left out (the rest go whole). */
export function mixPicks(options: readonly RunOption[], off: MixOff): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const o of options) {
    if (!o.sections?.length) continue;
    const keep = mixSections(o, off);
    if (keep.length < o.sections.length) out[o.id] = keep.map((s) => s.key);
  }
  return out;
}

/**
 * Ticked sections of two different options that change the same part of the same file: "A and B both change
 * Header.tsx line 12". On a draft file (SY-3) no file or line is named: "A and B both change the same part".
 */
export function mixClashes(options: readonly RunOption[], off: MixOff, draft = false): string[] {
  const list = options.flatMap((o) => mixSections(o, off).map((s) => ({ o, s })));
  const out = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const x = list[i]!;
      const y = list[j]!;
      if (x.o.id === y.o.id || x.s.file !== y.s.file) continue;
      const whole = x.s.start === undefined || y.s.start === undefined;
      if (!whole && !(x.s.start! <= y.s.end! && y.s.start! <= x.s.end!)) continue;
      const pair = `${x.o.letter} and ${y.o.letter} both change`;
      if (draft) {
        out.add(`${pair} the same part`);
        continue;
      }
      const name = x.s.file.split("/").pop() ?? x.s.file;
      if (whole) {
        out.add(`${pair} ${name}`);
        continue;
      }
      const a = Math.max(x.s.start!, y.s.start!);
      const b = Math.min(x.s.end!, y.s.end!);
      out.add(`${pair} ${name} ${a === b ? `line ${a}` : `lines ${a}–${b}`}`);
    }
  }
  return [...out];
}

/**
 * A section's visible name, in plain words: "InvoiceTable.tsx · lines 16–18" (a whole-file change: "InvoiceTable.tsx ·
 * whole file"). On a draft file (SY-3) no file or line: "Change 2". The code line itself goes only in the tooltip, so
 * code words (`ref`, `push`) never show on the card.
 */
export function sectionName(s: RunOptionSection, index: number, draft = false): string {
  if (draft) return `Change ${index + 1}`;
  const name = s.file.split("/").pop() ?? s.file;
  if (s.start === undefined) return `${name} · whole file`;
  const end = s.end ?? s.start;
  return `${name} · ${end === s.start ? `line ${s.start}` : `lines ${s.start}–${end}`}`;
}
