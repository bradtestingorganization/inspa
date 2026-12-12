/**
 * Base64 checks for request bodies that carry file bytes (reference images, assets, fonts, Scratch images) (#1278).
 *
 * These strings run to millions of characters, so they never go through a regular expression: under CI load V8 can
 * throw `RangeError: Maximum call stack size exceeded` out of a regexp run on a multi-megabyte subject, which turned the
 * routes' 400s into 500s. A plain loop over char codes has no such limit. Check the size first ({@link base64Bytes}),
 * then the alphabet ({@link isBase64}), so an oversize body costs no scan at all.
 */

import { z } from "zod";

/** How many bytes a base64 string decodes to, counting `=` padding at the end as the routes do. */
export function base64Bytes(data: string): number {
  return Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
}

/**
 * True for plain base64 with no `data:` prefix: one or more of `A-Z a-z 0-9 + /`, then at most two `=`.
 * The same strings `/^[A-Za-z0-9+/]+={0,2}$/` accepts, checked without a regular expression.
 */
export function isBase64(data: string): boolean {
  let end = data.length;
  if (end > 0 && data.charCodeAt(end - 1) === 61 /* = */) end--;
  if (end > 0 && data.charCodeAt(end - 1) === 61) end--;
  if (end === 0) return false;
  for (let i = 0; i < end; i++) {
    const c = data.charCodeAt(i);
    const ok = (c >= 65 && c <= 90) /* A-Z */ || (c >= 97 && c <= 122) /* a-z */ || (c >= 48 && c <= 57) /* 0-9 */ || c === 43 /* + */ || c === 47; /* / */
    if (!ok) return false;
  }
  return true;
}

/** A schema for base64 with no `data:` prefix, at most `max` bytes decoded: size first (it stops the parse), then the alphabet. */
export const base64Of = (max: number) =>
  z
    .string()
    .refine((d) => base64Bytes(d) <= max, {
      message: `at most ${max / (1024 * 1024)} MB`,
      abort: true,
    })
    .refine(isBase64, "base64, no data: prefix");
