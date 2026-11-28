# Inspa logo

## Ink v8: the wordmark and the orb

The product is **inspa**, always lowercase. Since Ink v8 (the canvas redesign) it has two marks:

| File | Use |
|---|---|
| `inspa-wordmark.svg` / `inspa-wordmark-on-dark.svg` | Plain lowercase "inspa", heavy and wide, outlined to paths (the same outline as the UI's `Wordmark.tsx`). It appears **only** on Home and on the splash when a project opens; never in the canvas top bar |
| `inspa-orb.svg` / `inspa-orb-on-dark.svg` | The live mark at rest: the accent core with a soft halo. In the top bar it is the main-menu button ("Claude Code ready") |
| `inspa-orb-busy.svg` / `inspa-orb-busy-on-dark.svg` | A still of the orb while the agent works: a cyan core and the comet (agent tint, then the spark stops, then a white head). In the UI the comet runs round it in 1.5s, `cubic-bezier(.45,.05,.55,.95)` |

The pen nib and the Y2K star were tried and rejected. The Handles mark below stays for icons, the favicon and the website until those move to the orb.

## The Handles mark

The mark is a block with its eight selection handles: an element, selected in place. Designers know it on sight, because it is the bounding box from every layout tool they have used. It is also a pixel sun: the user's product is the brightest thing on screen. The wordmark is "Inspa" in Geist Bold with -0.03em tracking, outlined to paths, so the files render without the font.

The mark was redrawn in #1338 (founder decision, 2026-11-10). The old mark was four corner brackets around the block, which is the "scan" icon in many other apps.

| File | Use |
|---|---|
| `inspa-logo.svg` | Horizontal lockup on light grounds (the default: docs, README, the website header) |
| `inspa-logo-on-dark.svg` | Horizontal lockup on dark grounds |
| `inspa-mark.svg` / `inspa-mark-on-dark.svg` | The mark alone (avatars, small spaces), down to 20px |
| `inspa-logo-spark.svg` / `inspa-logo-spark-on-dark.svg` | The lockup with spark handles: launch posts, the product page hero |
| `inspa-mark-spark.svg` / `inspa-mark-spark-on-dark.svg` | The mark with spark handles: social avatars, stickers, splash screens |
| `inspa-mark-mono.svg` / `inspa-mark-mono-on-dark.svg` | One ink, block included: stamps and single-colour print |
| `inspa-mark-pixel.svg` / `inspa-mark-pixel-on-dark.svg` | The mark on a 16-unit grid, for 16px and below |
| `favicon.svg` | The pixel mark with spark handles on an ink tile, for browser tabs; also `packages/ui/public/favicon.svg` (keep the two identical; the website's brand test in Inspa Cloud checks) |
| `app-icon.svg` | The mark with spark handles on a rounded ink tile, 512px, for app icons |

Colours: ink `#141414` (or `#F0F0F0` on dark), block `#2B59FF` (`--ip-accent`; `#3D66FF` on dark). The block is always the accent: it is the one place blue appears with nothing selected, and it means the same thing.

## Construction

The mark is drawn on a 32-unit grid: 2 margin, 4 handle, 4 gap, 12 block, 4 gap, 4 handle, 2 margin. The handles are 4-unit squares with a 0.5 radius at the four corners and the four edge midpoints; the block is 12 units with a 2.5 radius.

Leave clear space of one handle (4 units) around the logo. Don't recolour the block, turn the handles into dots, drop handles, join them with a line, rotate the mark, or set the wordmark in another font.

## Spark variants

The handles take the three spark stops in diagonal bands, flat (no gradient): violet at the top left, cyan across the diagonal, pink at the bottom right.

| Ground | Violet | Cyan | Pink |
|---|---|---|---|
| Light (`*-spark.svg`) | `#7C3AED` | `#0891B2` | `#DB2777` |
| Dark (`*-spark-on-dark.svg`, the favicon and the app icon) | `#A78BFA` | `#22D3EE` | `#F472B6` |

These are the same stops as the spark stroke in the editor (the agent at work). Use the spark variants for launch moments, the product page and icons, not in the editor's chrome at rest.

## Pixel mark and favicon

`inspa-mark-pixel.svg` is the mark on a 16x16 grid with `shape-rendering="crispEdges"`: 2-pixel handles at 1, 7 and 13, and a 6x6 block at 5. `favicon.svg` puts it on an ink tile with stepped corners (handles at 2, 7 and 12, in the spark stops). At 16px each unit is one device pixel and at 32px exactly two. Don't scale either to a size that is not a multiple of 16; use `inspa-mark.svg` for larger sizes.

## Minimum sizes

| File | Smallest |
|---|---|
| Logo lockups | 20px tall (below that the wordmark closes up; use the mark) |
| Mark, flat or spark | 20px (below that use the pixel mark) |
| Pixel mark and `favicon.svg` | 16px, in multiples of 16 |

![The logo on light and dark grounds, at several sizes](inspa-logo-sheet.png)

The two directions that were not chosen (Orbit and Beam) and the pixel icons drawn with the mark are in `docs/design/ink-logo/` at the repo root.
