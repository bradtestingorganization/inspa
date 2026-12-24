# inspa brand

The product is **inspa**, always lowercase: inspa, inspa Cloud. The source of truth is the Brand page of the inspa master doc; these files are its exports.

![The logo on light and dark grounds, at several sizes](inspa-logo-sheet.png)

## The mark

A selected frame holding a spiral: something taking shape, right where it is.

1. **The selection.** A blue frame with four handles, exactly what a selected element looks like on the canvas. Blue means selected, here and in the product.
2. **The frame behind.** An ink frame offset down and right: the real code under the design, and a hard drop shadow.
3. **The spiral.** Something taking shape. When an agent is working, and only then, it takes the spark gradient.

The wordmark is lowercase Instrument Sans Bold at -2% tracking, outlined to paths, so the files render without the font. Use the files, never typed text, for the logo.

## Files

| File | Use |
| --- | --- |
| `inspa-logo.svg` / `inspa-logo-on-dark.svg` | The horizontal lockup: docs, README, the website and Cloud headers (26 px tall in Cloud) |
| `inspa-logo-stacked.svg` / `inspa-logo-stacked-on-dark.svg` | The mark over the wordmark: the splash screen, square spaces |
| `inspa-mark.svg` / `inspa-mark-on-dark.svg` | The mark alone, 32 px and up: the top bar, avatars. Inside the product only the mark is used |
| `inspa-mark-small.svg` | The small cut for 16 to 32 px: heavier lines, bigger handles, fewer turns |
| `inspa-mark-mono.svg` / `inspa-mark-mono-on-dark.svg` | One colour, ink or white: stamps, single-colour print |
| `inspa-mark-working.svg` | The mark while an agent works: the spiral in the spark gradient |
| `inspa-mark-frame.svg` + `inspa-spiral-working.svg` | The two layers of the working mark, for the top bar. Rule (29 Nov): the mark never spins as a whole and its centre never moves. The spiral line winds: its stroke draws in from the centre outward and back (stroke-dashoffset on the path, 2.4 s, ease-in-out), spark-coloured, then settles to ink. The files themselves are still; the app animates the path (`@inspa/kit/shell.css` `.v-mark-spiral`). Reduced motion: a still spark-coloured spiral |
| `app-icon.svg` / `app-icon-working.svg` | The app icon on its ink tile, at rest and while an agent works. The desktop app's icons and installer pictures are drawn from these files: after a change, run `node apps/desktop/scripts/brand-images.mjs` |
| `favicon.svg` | The small cut on the ink tile, for browser tabs. `packages/ui/public/favicon.svg` is a copy: keep the two identical |
| `inspa-logo-sheet.png` | The sheet above, for quick reference |

## Colour

| Name | Light | On dark | Where |
| --- | --- | --- | --- |
| Ink | `#1c1b18` | `#f2f0ea` | The wordmark, the spiral, the frame behind |
| Selection blue | `#2f5bff` | `#5b7dff` | The logo's frame and handles, and what's selected in the product. Nothing else |
| Spark | `#7c3aed` `#0891b2` `#db2777` | `#a78bfa` `#22d3ee` `#f472b6` | The spiral while an agent works. Never at rest |

The brand and the product share one palette and one type system, Studio: Instrument Sans for interface and headings, Instrument Serif italic for one word of emphasis, IBM Plex Mono for code, paths and tokens. The full tokens, light and dark, are on the master doc's Design system page and in `packages/kit`.

## Clear space and size

- Keep two handle-widths clear on every side of the logo.
- The logo no smaller than 96 px wide.
- The mark alone down to 16 px, using `inspa-mark-small.svg` below 32 px.
- Don't recolour the frame, drop or round off handles, rotate the mark, colour the spiral at rest, or set the wordmark in another font.
