# Research: design tokens round trip

Queue question: "Design tokens round trip: reading tokens from Tailwind v4, CSS variables, and design-token JSON, editing them on the canvas, and writing them back without churn."

Research only. No source was changed. Refs are to `main` as of 11 Dec 2026 and to open PR #1551 (branch `agent/1505-tokens-round-trip`, TK-1 #1505), which was opened after this question was queued. Master doc pages read: PM-Specs-TK, E14 System, Decisions. Web sources are linked inline.

**Short answer:** most of the round trip already exists, or lands with #1551. inspa reads all three formats, edits per mode and splices values into the source without reformatting. The remaining risks are not the parsers. They are four places where the edit goes somewhere the user didn't mean, or changes more than one value:

1. **Generated files.** When token JSON is built into CSS, the edit is written to the *generated* CSS. The next build silently undoes it.
2. **Colour notation.** The inspector's colour model is hex/rgb only, so editing an `oklch()` token (Tailwind v4's default notation) rewrites it as hex.
3. **DTCG 2025.10 values.** The stable spec writes colours and dimensions as objects. inspa's JSON reader skips them, so a spec-conformant `tokens.json` shows *no tokens*.
4. **Modes in JSON.** inspa reads modes only through `$extensions.mode`, a tool convention. The standard is now the 2025.10 Resolver Module, which inspa doesn't read.

Fix those, add an "is this the source?" verdict per token, and TK-2 (#1534) can ship on a model that never lies about where a change lands.

---

## 1. What exists today

### 1.1 Reading (`packages/core/src/context.ts`)
- **Discovery** (`discoverTokens`, `context.ts:441-523`) reads these files, in this order:
  - `tokens.css`, `theme.css`, `*.tokens.css` and `tokens.json` anywhere under the root (CSS first);
  - Tailwind v4 stylesheets, `@theme` blocks only (`tailwind-tokens.ts`, #749);
  - a Next.js `globals.css` (`:root` and theme blocks, #1217).
  - `inspa.config.json` `"tokens"` overrides discovery.
  - Duplicate names are resolved as "first file with a base value wins". Per-mode values merge, and the first file to set a mode wins it.
- **Modes in CSS** (`token-themes.ts`, #747) are read from `[data-theme=…]`, `.dark`, `@media (prefers-color-scheme: dark) { :root }` and Tailwind's `@variant dark`.
- **JSON** (`parseJsonTokens`, `context.ts:417-440`): flat, nested, `$value` or `value`. Modes come only from `$extensions.mode` / `.modes` (`jsonModes`, `context.ts:400-411`). **Only string or number values are read.**
- **Tailwind v3** (`tailwind/config.ts`) is parsed as code, never run, and only for the class → value map that Checks uses. It is not a token source for editing (`tailwind-tokens.ts:8-9`).
- `node_modules`, `dist` and `build` are skipped (`context.ts:169`).

### 1.2 Writing
- **Value, per mode** (`edit/token-value.ts`): `setTokenModeValueInCss` splices only the value span, so indentation, comments and `!important` survive. It can add a missing mode declaration to an existing mode block. One write is one `tokens` session step, so one Undo.
- **Add** (`tokens-write.ts`, Make token #409): the new token goes next to tokens of the same kind.
- **Rename everywhere** (`edit/rename-token.ts`, #454): a whole-name rewrite across source and style files. It is planned first and refused rather than partial.
- **Figma variables** (`figma-tokens.ts`, #557) come in as proposals (`new`/`changed`/`conflict`/`same`) and are written to CSS. #1325 (security) adds per-mode checks.
- **Handoff export** (`cli/src/static/handoff.ts:122`) writes DTCG JSON with string `$value`s.

### 1.3 What #1551 adds (TK-1, open)
- `edit/token-json.ts` is an offset-recording JSON scanner. JSON values are spliced, so key order, spacing and escapes stay byte-for-byte. It supports per-mode edits through `$extensions.mode.<id>`, add-in-group, and rename with `{alias}` rewrite.
- `token-model.ts` gives one entry per token: format, values per mode, alias chain per mode (`var(--x)`, `{a.b}`), resolved values, definitions, and optional usages. It is served at `GET /api/tokens/model`.
- Tests:
  - a no-op round trip is byte-identical on Tailwind, CSS and JSON fixtures;
  - a dark-mode edit is a one-line diff;
  - a rename is one undo;
  - aliases survive edits.
- The fixtures in #1529 add `tokens-tailwind4`, `tokens-cssvars` and `tokens-json` with goldens, plus a churn checker (`e2e/token-churn.mjs`).

**Verdict:** the parsing and splicing core is good. The PM-Specs-TK problem statement says inspa "only reads :root variables and writes literal values". That is out of date, and product should correct it (§6).

## 2. The four gaps

### 2.1 Edits land in generated files (the worst one)
- **Mechanism.** A team that keeps tokens in JSON almost always builds CSS from them (Style Dictionary, Terrazzo or a script). Discovery reads both files, and CSS comes first (`context.ts:465-485`). `tokenValueFile` then picks the first CSS definition (`token-value.ts:182-199`). So the edit is written to the build output, HMR shows it, and the user believes it is saved. The next `npm run tokens` puts the old value back.
- **This is the exact shape of #1529's own `tokens-json` fixture.** Its `src/tokens.css` starts with `/* Generated from tokens/tokens.json by build-tokens.mjs. Do not edit … */`. #1551 makes JSON editable only when there is *no* CSS definition, so on this fixture the edit still goes to the generated CSS. I inferred this from discovery order and `tokenValueFile`. I didn't run it.
- **The same hazard applies to Tailwind and other generated output.** Style Dictionary writes a "Do not edit + Timestamp" header by default (`showFileHeader` defaults to true, [README](https://app.unpkg.com/style-dictionary@5.5.0/files/README.md)). Others use "DO NOT EDIT" / "auto-generated" comments.

**Options**

| Option | Pros | Cons |
| --- | --- | --- |
| A. Detect "generated" files: a header comment matching `/do not edit\|auto-?generated\|generated (from\|by)/i` in the first 5 lines, or a path under a build `outDir`. Then prefer the source token of the same name (JSON → `--a-b-c`) and write there. | Zero-config. Matches every common pipeline. | Heuristic. A missed header still writes to the output. |
| B. `inspa.config.json` `"tokens": { "source": [...], "generated": [...] }` | Exact. | Nobody configures it before the bug bites. |
| C. Write both files (JSON, plus a splice into the built CSS for instant HMR). | Instant preview, and the source is right. | Two writes per edit, though still one Undo. The built CSS may be reformatted by the next build anyway, which is fine because it is generated. |

**Recommendation:** A, with B as the override, plus C's behaviour when a generated file is found. Write the source, and also splice the generated CSS so the frame updates in under 100 ms (E14 SY-6) without waiting for the user's build. Show the verdict in the model as `source: "json" | "css" | …` and `generatedFrom?: file`. Tell the user once: "Saved to tokens/tokens.json. src/tokens.css is generated; run `npm run tokens` (or your build) to regenerate." If no source can be found for a token in a generated file, refuse the edit and say why (PM-Specs-TK already lists "a token defined in a package: read-only, says why").

### 2.2 Colour notation churn
- Tailwind v4's default palette and its docs use `oklch()` ([Tailwind theme docs](https://tailwindcss.com/docs/theme)). shadcn-style themes do the same.
- The inspector's colour value is hex-only: `hexOf` turns `rgb()`/hex into `#rrggbb` and returns null for anything else (`editor/src/inspector/fieldModel.ts:190-199`).
- So a colour-picker change to `--color-brand-500: oklch(0.62 0.19 259)` is written as `#…`. That is churn the no-op tests can't catch, because they never pass through the picker.
- It is also lossy. oklch can express P3 colours that hex can't.

**Recommendation:** the writer (core) owns notation. Add `formatColourLike(previous, next)`: if the previous value was `oklch()`, `hsl()`, `rgb()` or hex, write the new colour in the same notation and precision (number of decimals, `%` vs unitless lightness, slash alpha). The picker can still edit in sRGB. The written text follows the file. Test: edit every colour token on each fixture through the editor path and assert that the notation is unchanged.

### 2.3 DTCG 2025.10 values are objects
- The format reached its first stable version, 2025.10, on 28 Oct 2025 ([announcement](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/), [TR 2025.10](https://www.designtokens.org/tr/2025.10/)). Per the [format module](https://www.designtokens.org/tr/drafts/format/):
  - a colour `$value` is an object (`{ "colorSpace": "srgb", "components": [1,0,0], "alpha"?, "hex"? }`);
  - a dimension is `{ "value": 16, "unit": "px" }`;
  - `$type` is inherited from the closest parent group, and tools "MUST NOT" guess the type from the value;
  - aliases are `{a.b}` (whole tokens) or `$ref` JSON Pointer (properties too);
  - groups may use `$extends`.
- Both `parseJsonTokens` (`context.ts:428-431`) and #1551's scanner (`token-json.ts:166-179`) accept only string or number `$value`s. An object `$value` isn't a token, and its `$`-keys are skipped. **So a spec-conformant file yields zero tokens, with no error.**
- Our own handoff export (`handoff.ts:122`) writes the older string form. That is fine for reading back, but it is not 2025.10.
- Figma announced native DTCG variable import/export at Schema 2025 (community reports say coverage is partial, e.g. no composite tokens and no descriptions: [Figma forum](https://forum.figma.com/ask-the-community-7/native-variable-export-feature-47831)). Files exported by Figma, Penpot or TokensBrücke are exactly what a designer will drop into a repo.

**Recommendation:**
- Read 2025.10 colour and dimension objects. Convert them to CSS text for the model (`components` → `color(srgb …)`/`oklch(…)` by `colorSpace`, preferring `hex` when present for sRGB; dimension → `16px`).
- Write them back **as objects in the same shape**. Splice only `components`/`hex`/`alpha`, or `value`/`unit`, and keep the key order. #1551's offset scanner already makes this a small extension: record offsets for nested values.
- Inherit `$type` from groups.
- Resolve `$ref` pointers to whole tokens. Property-level `$ref` and `$extends` are read-only for now (say so; don't guess).
- Bring the handoff export up to 2025.10 objects behind the same converter.

### 2.4 Modes in JSON: `$extensions.mode` vs the Resolver Module
- inspa (and #1529's fixture) carries JSON modes as `$extensions.mode`, a tool convention. The DTCG standard way is the **Resolver Module 2025.10** ([final report](https://www.w3.org/community/reports/design-tokens/CG-FINAL-resolver-20251028/)):
  - a `*.resolver.json` with `sets`, `modifiers` (e.g. `theme` with `contexts: { light: [{$ref: "theme/light.json"}], dark: […] }`, `default`) and a `resolutionOrder`;
  - later entries override earlier ones, and aliases resolve after flattening.
- Multi-axis cases (brand × theme) are still being argued over ([#381](https://lists.w3.org/Archives/Public/public-design-tokens-log/2026Jan/0027.html)).

**Recommendation:**
- Read a resolver when one exists. Expose each single modifier as inspa modes (`theme: light | dark` → modes `light`, `dark`, with `default` as base).
- An edit in mode X writes into the file of that modifier context that defines the token. If no context file defines it, write to the context's last source (the same "first block of that mode" rule CSS uses).
- Treat two or more modifiers as a read-only matrix in v1: show the values, and refuse edits that would need a choice of axis.
- Keep `$extensions.mode` as the fallback (it is already shipped and in the fixtures).
- Don't invent our own `$modes`.

## 3. Smaller findings
- **Tailwind `@theme inline` / `--*: initial`.** `@theme inline` tokens that reference `var(--x)` are aliases whose target lives in `:root`/`.dark`. #1551's alias chain handles `var()`, so check that the inline case resolves per mode (the dark value comes from `.dark { --x }`, not `@theme`). `--color-*: initial` is skipped on read (good) and must never be "edited". Add both to the tailwind4 fixture.
- **Instant preview.** For the 100 ms budget, the frame should get the new value through `document.documentElement.style.setProperty` before the file write and HMR round-trip. Then the write lands. On failure, revert the preview and show the reason. That makes generated files, slow Next HMR and refused edits feel the same.
- **Tailwind v3 and TS theme objects** (`tailwind.config.ts`, MUI/Chakra/vanilla-extract) stay read-only in v1. The edit is refused with "Ask your agent to change it" (`token-value.ts:194-197`). The agent path already exists, and the long tail isn't worth a writer before v1.
- **Rename** across JSON groups is refused (#1551). Keep it that way.

## 4. How competitors do it (why this matters)
- **Figma:** variables plus modes per collection are the design-side source. Native DTCG export/import is still maturing. Tokens never touch the repo without a plugin or CI pipeline (Tokens Studio, TokensBrücke).
- **Penpot:** native design tokens. Its CEO frames 2025.10 as the interop point ([announcement](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/)).
- **v0, Lovable, Cursor, Onlook:** tokens are whatever the agent writes into code. There is no token model, no per-mode edit and no guarantee of no churn.
- **inspa's edge** is being the one tool where changing `brand-500` in dark mode edits *the repo's own source of truth*, in place, live, with one undo. Gaps 2.1 and 2.2 are what would make that promise false in real repos.

## 5. Proposed tickets

The order is 1 → 2 → 3, then 4. #1551 (TK-1) should merge first. None of these replaces TK-1, TK-2, DX-10 or DS-1.

**T1. Edit the source, not the build output (engine, P1 within v1-push).**
- **What:** generated-file detection (header comment, `inspa.config.json` `tokens.source`/`tokens.generated`), source mapping (built CSS `--a-b-c` ↔ JSON `a.b.c`), and a dual write (source, plus a splice into the generated file for live preview) as one session step.
- **Model:** `generatedFrom` and `editable: true | { reason }` per definition.
- **Acceptance:**
  1. On #1529's `tokens-json` fixture, a dark edit of `color.brand.500` changes one line in `tokens/tokens.json`. `src/tokens.css` updates too, the frame updates live, and one Undo reverts both.
  2. Running the fixture's `npm run tokens` afterwards leaves the new value in place.
  3. A token whose only definition is in a generated file with no source found is refused with a reason naming the file.
  4. Unit test: the header detector on Style Dictionary, Terrazzo and hand-written headers.

**T2. Keep colour notation on write (engine; editor change only if the picker must pass the raw colour).**
- **What:** `formatColourLike` in core, used by `setTokenValue`, Make token "near" placement, and Figma accept.
- **Acceptance:**
  1. On the tailwind4 fixture, picker edits of an `oklch()` token write `oklch()` with the same precision.
  2. The same holds for `hsl()` (with and without commas), `rgb()` (with slash alpha) and 3/6/8-digit hex.
  3. Out-of-sRGB oklch values survive a no-op edit byte-for-byte.
  4. An e2e test drives the real inspector colour field, not the API.

**T3. Read and write DTCG 2025.10 values (engine; fixture rows by platform).**
- **What:**
  - object colour and dimension `$value` read and written in their own shape;
  - group `$type` inheritance;
  - whole-token `$ref`;
  - `$extends` and property `$ref` read-only, with a reason.
  - Handoff export emits 2025.10.
- **Acceptance:**
  1. A `tokens-dtcg2025` fixture (colour objects with and without `hex`, dimensions, inherited `$type`, `{alias}` and `$ref`) reads with the same golden shape as `tokens-json`.
  2. A no-op round trip is byte-identical.
  3. A colour edit changes only `components`/`hex` (one or two lines).
  4. Handoff `tokens.json` validates against the 2025.10 schema and re-imports to the same model.

**T4. Resolver Module modes (engine; after T3).**
- **What:** read a `*.resolver.json`, with single-modifier contexts as inspa modes and per-mode edits written to the context file that defines the token. Two or more modifiers are read-only, with a reason. `$extensions.mode` stays the fallback.
- **Acceptance:**
  1. On a resolver fixture (base set + `theme` light/dark), the model lists `light`/`dark`.
  2. A dark edit changes one line in `theme/dark.json`.
  3. A brand × theme resolver shows its values and refuses edits with a reason.

**T5. Instant token preview (editor + engine, small; can go with TK-2 #1534).**
- **What:** before the write, set the custom property on each live frame's root. Revert it on refusal or failure.
- **Acceptance:** an e2e test measures click → frame colour under 100 ms on ledgerly (E14 SY-6), and a refused edit (T1 case 3) visibly reverts.

## 6. Notes for product
- PM-Specs-TK "Problem" says inspa "only reads :root variables and writes literal values". That was stale before #1551. Suggest: "inspa reads all three formats but edits only CSS; TK-1 adds JSON and one model; T1–T4 make the edit land in the source of truth."
- #1505's body says "If research runs first, fold its report into this ticket". TK-1 is already built, so these are follow-ups, posted as a comment on #1505.
- TK-2 (#1534) should show `editable`/`generatedFrom` from T1 in the panel ("Edits go to tokens/tokens.json"), so the designer sees where a change lands before making it.

## Risks
- The header heuristic can produce false negatives. Mitigations: the config override, and a one-time "this file looks generated?" prompt when an edited CSS file is rewritten by something else within 10 s of our write (a watcher already exists for HMR).
- The resolver spec is new and multi-axis is unsettled. Shipping only single-modifier edits keeps us from betting on a shape that may change.
- Colour conversion precision can cause a one-digit diff on round trip. T2's test requires byte-identical no-op edits, so conversion runs only when the value actually changed.
