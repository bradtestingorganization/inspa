#!/usr/bin/env node
/**
 * Clears the dist/ of every package whose build is a bundler writing content-hashed file names, before `turbo run
 * build` (#1046).
 *
 * On a cache hit turbo restores a task's cached outputs over what is on disk without deleting anything first. Vite
 * names each bundle file by its content hash (assets/index-<hash>.js), so after a build of changed sources and a build
 * of the reverted ones, packages/ui/dist held both bundles: index.html pointed at the restored one, but the other
 * stayed next to it, and a check that greps dist/assets/index-*.js read the stale code. With the folder gone, a cache
 * hit restores exactly the cached build and a miss builds into an empty folder (vite empties it anyway).
 *
 * Only bundler outputs are cleared: the tsc-built packages keep their dist/, because their incremental build info
 * (turbo.json) would skip re-emitting the files a cleared dist/ had lost.
 */
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo-relative dist/ folders of the packages built by a bundler with hashed file names. */
export const BUNDLE_DISTS = ["packages/ui/dist", "examples/ledgerly/dist"];

/** Removes each bundle dist/ under `root`; a missing one is fine. Returns the folders it was asked to clear. */
export function clearBundleDists(root, dists = BUNDLE_DISTS) {
  for (const dist of dists) rmSync(join(root, dist), { recursive: true, force: true });
  return dists;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) clearBundleDists(join(dirname(fileURLToPath(import.meta.url)), ".."));
