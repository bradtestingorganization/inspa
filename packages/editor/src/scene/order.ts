/**
 * Fractional-index order keys (WF-1, DR-1b): a layer's place among its siblings is a string that sorts between its
 * neighbours', so a move or reorder rewrites only that layer's key, never a shared list. Base-62 keys with a
 * variable-length integer head, so appending keeps keys short (2,000 appends stay under 4 characters).
 *
 * The scheme is the one in David Greenspan's "Implementing Fractional Indexing" (the `fractional-indexing` package,
 * CC0); it lives here rather than as a dependency so the editor lane needs no change to the shared package files.
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = DIGITS[0]!;
const SMALLEST_INTEGER = "A" + ZERO.repeat(26);

/** The midpoint of two fraction digit strings; `b` null is 1. Neither may end in the zero digit. */
function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`order: ${a} >= ${b}`);
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? ZERO) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]!) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

const integerLength = (head: string): number => {
  if (head >= "a" && head <= "z") return head.charCodeAt(0) - 97 + 2;
  if (head >= "A" && head <= "Z") return 90 - head.charCodeAt(0) + 2;
  throw new Error(`order: bad head ${head}`);
};

const integerPart = (key: string): string => {
  const n = integerLength(key[0] ?? "");
  if (n > key.length) throw new Error(`order: bad key ${key}`);
  return key.slice(0, n);
};

/** True for a key this module could have made. */
export function isOrderKey(key: unknown): key is string {
  if (typeof key !== "string" || !key || key === SMALLEST_INTEGER) return false;
  try {
    const i = integerPart(key);
    if (![...key].every((c) => DIGITS.includes(c))) return false;
    return !key.slice(i.length).endsWith(ZERO);
  } catch {
    return false;
  }
}

function increment(x: string): string | null {
  const [head, ...digs] = x.split("") as [string, ...string[]];
  let carry = true;
  for (let i = digs.length - 1; carry && i >= 0; i--) {
    const d = DIGITS.indexOf(digs[i]!) + 1;
    if (d === DIGITS.length) digs[i] = ZERO;
    else {
      digs[i] = DIGITS[d]!;
      carry = false;
    }
  }
  if (!carry) return head + digs.join("");
  if (head === "Z") return "a" + ZERO;
  if (head === "z") return null;
  const h = String.fromCharCode(head.charCodeAt(0) + 1);
  if (h > "a") digs.push(ZERO);
  else digs.pop();
  return h + digs.join("");
}

function decrement(x: string): string | null {
  const [head, ...digs] = x.split("") as [string, ...string[]];
  let borrow = true;
  for (let i = digs.length - 1; borrow && i >= 0; i--) {
    const d = DIGITS.indexOf(digs[i]!) - 1;
    if (d === -1) digs[i] = DIGITS[DIGITS.length - 1]!;
    else {
      digs[i] = DIGITS[d]!;
      borrow = false;
    }
  }
  if (!borrow) return head + digs.join("");
  if (head === "a") return "Z" + DIGITS[DIGITS.length - 1];
  if (head === "A") return null;
  const h = String.fromCharCode(head.charCodeAt(0) - 1);
  if (h < "Z") digs.push(DIGITS[DIGITS.length - 1]!);
  else digs.pop();
  return h + digs.join("");
}

/** A key that sorts strictly between `a` and `b` (null: no bound on that side). Throws unless `a < b`. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`order: ${a} >= ${b}`);
  if (a === null) {
    if (b === null) return "a" + ZERO;
    const ib = integerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint("", fb);
    if (ib < b) return ib;
    const d = decrement(ib);
    if (d === null) throw new Error("order: out of keys");
    return d;
  }
  const ia = integerPart(a);
  const fa = a.slice(ia.length);
  if (b === null) {
    const i = increment(ia);
    return i === null ? ia + midpoint(fa, null) : i;
  }
  const ib = integerPart(b);
  if (ia === ib) return ia + midpoint(fa, b.slice(ib.length));
  const i = increment(ia);
  if (i === null) throw new Error("order: out of keys");
  return i < b ? i : ia + midpoint(fa, null);
}

/** `n` keys in order, all strictly between `a` and `b`. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  const out: string[] = [];
  let lo = a;
  for (let i = 0; i < n; i++) out.push((lo = keyBetween(lo, b)));
  return out;
}
