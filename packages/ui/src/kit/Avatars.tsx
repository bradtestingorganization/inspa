/**
 * Kit Avatars (#132): the people in the room (master doc, Design system › Components › Chips, badges, people).
 * Base UI Avatar: initials on the person's colour (--person-1..4, in that order unless a person brings their own),
 * a photo when there is one. Pills only here and on the live dot. The stack overlaps by 6 px with a paper ring, and
 * `live` adds "N here now" in --live with the dot.
 */
import { Avatar as BaseAvatar } from "@base-ui/react/avatar";
import type { ReactNode } from "react";

export type PersonColor = 1 | 2 | 3 | 4;

export interface Person {
  name: string;
  /** Two letters by default from the name ("Maya Chen" → "MC"). */
  initials?: string;
  /** A photo; the initials show until it loads, and if it fails. */
  src?: string;
  /** Their colour in the fixed set; by default the next one in --person-1..4 order. */
  color?: PersonColor;
}

export interface AvatarsProps {
  people: Person[];
  /** Show at most this many; the rest become one "+N". */
  max?: number;
  /** Add the live label: the dot and "N here now". */
  live?: boolean;
  /** What the stack is, for screen readers. Defaults to the names. */
  "aria-label"?: string;
  className?: string;
}

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]!, words[words.length - 1]!].map((w) => [...w][0]) : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase();
}

export function Avatar({ person, index = 0 }: { person: Person; index?: number }) {
  const color = person.color ?? (((index % 4) + 1) as PersonColor);
  return (
    <BaseAvatar.Root className="ip-kit-av" data-person={color} role="img" aria-label={person.name} title={person.name}>
      {person.src ? <BaseAvatar.Image className="ip-kit-av-img" src={person.src} alt="" /> : null}
      <BaseAvatar.Fallback className="ip-kit-av-initials" aria-hidden="true">
        {person.initials ?? initialsOf(person.name)}
      </BaseAvatar.Fallback>
    </BaseAvatar.Root>
  );
}

export function Avatars({ people, max = 4, live = false, "aria-label": label, className }: AvatarsProps) {
  const shown = people.slice(0, Math.max(1, max));
  const more = people.length - shown.length;
  const here: ReactNode = live ? (
    <span className="ip-kit-live">
      <span className="ip-kit-dot" aria-hidden="true" />
      {people.length} here now
    </span>
  ) : null;
  return (
    <span className={["ip-kit-people", className].filter(Boolean).join(" ")}>
      <span className="ip-kit-avs" role="group" aria-label={label ?? people.map((p) => p.name).join(", ")}>
        {shown.map((p, i) => (
          <Avatar key={`${p.name}-${i}`} person={p} index={i} />
        ))}
        {more > 0 ? (
          <span className="ip-kit-av ip-kit-av--more" role="img" aria-label={`${more} more`}>
            <span aria-hidden="true">+{more}</span>
          </span>
        ) : null}
      </span>
      {here}
    </span>
  );
}
