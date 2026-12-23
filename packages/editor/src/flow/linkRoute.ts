/** Where a prototype's link runs: straight from the element to the screen beside or under it, with one bend when they are not in line. */
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Room between the arrow and the screen it points at. */
const END = 8;

/** The path from `el` (else the middle of `from`) to `to`, and where its pill sits: between the two screens. */
export function linkRoute(from: Box, to: Box, el: Box | null): { d: string; x: number; y: number } {
  const a = el ?? from;
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;
  const beside = to.x >= from.x + from.w || to.x + to.w <= from.x;
  if (beside) {
    const right = to.x >= from.x + from.w;
    const end = right ? to.x - END : to.x + to.w + END;
    const mid = right ? (from.x + from.w + to.x) / 2 : (to.x + to.w + from.x) / 2;
    const start = right ? a.x + a.w : a.x;
    if (cy >= to.y && cy <= to.y + to.h) return { d: `M${start} ${cy} H${end}`, x: mid, y: cy };
    const y = to.y + to.h / 2;
    return { d: `M${start} ${cy} H${mid} V${y} H${end}`, x: mid, y: (cy + y) / 2 };
  }
  const down = to.y >= from.y;
  const end = down ? to.y - END : to.y + to.h + END;
  const mid = down ? (from.y + from.h + to.y) / 2 : (to.y + to.h + from.y) / 2;
  const start = down ? a.y + a.h : a.y;
  if (cx >= to.x && cx <= to.x + to.w) return { d: `M${cx} ${start} V${end}`, x: cx, y: mid };
  const x = to.x + to.w / 2;
  return { d: `M${cx} ${start} V${mid} H${x} V${end}`, x: (cx + x) / 2, y: mid };
}
