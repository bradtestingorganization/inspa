/**
 * Next's dev server on webpack serves a page's scripts from disk while webpack may be writing them again for another page
 * that was opened. The answer is then a 200 with the first few kilobytes: the browser cannot parse it, the chunk never
 * registers, and Next's client waits two minutes before it gives up (`ChunkLoadError`). With several pages opening at
 * once this happens at the start of a session, so the proxy reads such a script to its end and asks again for one that
 * was cut short.
 */

/** A script webpack wrote for a page, as Next's dev server names it. */
export const isNextChunk = (method: string | undefined, url: string): boolean =>
  method === "GET" && /^[^?#]*\/_next\/static\/chunks\/[^?#]+\.js(?:[?#]|$)/.test(url);

/** Whether `body` starts as a webpack chunk does and does not end as one (`]);`). What is not such a chunk is never cut short. */
export function isCutShort(body: Buffer): boolean {
  if (body.length === 0) return true;
  const start = body.toString("latin1", 0, 1024);
  if (!/^(?:"use strict";\s*)?(?:\/\*\s*\* ATTENTION: An "eval|\(self\["webpackChunk)/.test(start)) return false;
  return !/\]\);\s*(?:\/\/# sourceMappingURL=\S+\s*)?$/.test(body.toString("latin1", Math.max(0, body.length - 1024)));
}
