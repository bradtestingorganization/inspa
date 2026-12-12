# Research: responsive design on the canvas

Queue question: "Responsive design on the canvas: breakpoints per screen, how Framer and Webflow present them, and how edits map to media and container queries."

Research note, 12 Dec 2026. No source was changed. Refs are `path:line` on `main` at the time of writing. Master doc pages read:
- E04 Frames (FR-5 Size chip, FR-7 Spread);
- E09 Inspector (IN-3 Scope chip);
- V3-07 Inspector;
- PM-Roadmap;
- Decisions (nothing on responsive).

The two questions queued ahead of this one (tokens round trip, onboarding) were already answered in `tokens-round-trip.md` and `onboarding.md`, so this run took the next open one. Web sources are linked inline. Treat third-party claims marked *unverified* as such.

**Short answer:** inspa already has most of the responsive model that Framer and Webflow have, and it writes real code:
- frames at any width;
- a size chip that lists the app's breakpoints (FR-5);
- Spread sizes (FR-7);
- a scope chip (IN-3) that writes `md:` / `md:max-lg:` / `dark:` classes, or `@media` rules in plain CSS.

What is missing is **trust**. Four bugs can make a scoped edit land in the wrong place or do nothing, and they are all cheap to fix:

1. **New `@media` blocks are appended at the end of the file**, so a new `md` rule overrides an existing `lg` rule at every width above `lg` (§2.1, reproduced).
2. **The scope chip reads a different breakpoint list from the size chip.** In a Tailwind v3 app with custom `screens`, it writes `md:`, which that app doesn't generate, so the edit does nothing (§2.2, reproduced).
3. **Desktop-first CSS gets mobile-first queries:** `min-width` rules next to the app's `max-width` ones, overlapping by 1 px (§2.3).
4. **An edit in a dark frame writes to light**, because the write scope ignores the frame's theme (§2.4).

Then the product gap. Framer, Webflow and Subframe all mark **which values are overridden at this size** and offer **Reset override**. inspa doesn't show this, and E09's "never flattened without asking" rule is unwired (§2.5).

Container queries are a later step: Tailwind v4 makes them cheap, and no competitor does them well yet (§4).

---

## 1. What exists today

### 1.1 Frames and sizes (E04)
- A screen has `viewport` / `w`. Its iframe renders at that width (`packages/ui/src/canvasModel.ts:157-182`).
- **FR-5 Size chip** (`packages/editor/src/frames/sizes.ts`, `SizeChip.tsx`):
  - lists the app's breakpoints, then Phone 390, Tablet 834, Desktop 1440 and Custom (240–3840, `sizes.ts:107-118`);
  - Simple mode shows device names only.
- **Edge drag** snaps to the breakpoints (`frames/FrameEdges.tsx`, `header.ts` `snapStops`). Resize Undo is in `resizeUndo.ts`.
- **FR-7 Spread sizes** (`sizes.ts:88-93`): one frame per breakpoint, or per preset when the app has none.
- **Size chip breakpoints** come from `GET /api/app/viewports` → `appBreakpoints` (`packages/core/src/app-viewports.ts:321`). It reads, in order of trust:
  - Tailwind v3 `theme.screens` / `extend.screens`, parsed and never run;
  - Tailwind v4 `@theme --breakpoint-*`, including `initial`;
  - `--breakpoint-*` / `--bp-*` / `--screen-*` tokens;
  - plain `@media` widths.
  - **It keeps the names** (`tablet`).

### 1.2 Scope of an edit (E09 IN-3)
- **The chip** (`packages/editor/src/inspector/scope.ts`) reads "md · light". The size is the widest breakpoint at or under the frame's width.
- **The menu**: All sizes / *md* and up / *md* only × Light only / Light and dark.
- **The default** is the frame's size and up (`defaultScope`, `scope.ts:69`). A plain-CSS app with no breakpoints defaults to All sizes (`writeScope.ts:37-40`).
- **Writes are wired end to end:**
  - `useWriteScope` (`writeScope.ts:46-58`) → `Design.tsx:232-258` → `hostInspector.ts:185-215`;
  - Tailwind: `tailwindChanges` (`packages/ui/src/editor2/designWrites.ts:15-18`) writes one change per variant (`md`, `md:max-lg`, `min-[900px]`, `dark`);
  - CSS: `/api/style-edit` with `media` and `themes` → `applyMediaRule` (`packages/agents/src/breakpoints.ts:258-281`).
- **Arbitrary widths**: a width Tailwind has no name for becomes `min-[900px]:` / `max-[900px]:` (`scope.ts:84-89`), so a class never silently does nothing *because of its name*. §2.2 is the case where it does anyway.
- **Scope chip breakpoints** come from `GET /api/breakpoints` → `discoverBreakpoints` (`breakpoints.ts:75-96`):
  - CSS `@media (min|max-width)` and `--breakpoint*|--bp*|--screen*` tokens, via one regex (`breakpoints.ts:35-47`);
  - **widths only, no names, no Tailwind v3 config**;
  - the host then keeps only the widths (`packages/ui/src/editor2/EditorHost.tsx:679-690`).

### 1.3 Legacy
- `packages/ui/src/breakpointScope.ts` (#395, a desktop-first "this size and below" model) is still imported by `packages/ui/src/api/styles.ts` to parse `/api/breakpoints`. That is debt (two scope models in the tree), not a user-facing bug.
- **No container-query support anywhere.** There are no `@container` / `@sm:` reads or writes in `packages/`.

## 2. Gaps, worst first

### 2.1 New `@media` blocks land in the wrong cascade order (correctness, engine)
- `applyMediaRule` reuses an existing block with the same query. Otherwise it appends the new block at the **end of the file** (`breakpoints.ts:279-280`).
- In a mobile-first sheet, min-width blocks must be in ascending order: same specificity, so the later block wins. Reproduced with vitest:

```
input:   .card { padding: 8px; }  @media (min-width: 1024px) { .card { padding: 24px; } }
apply:   applyMediaRule(css, "(min-width: 768px)", ".card", [["padding","16px"]])
output:  .card { padding: 8px; }
         @media (min-width: 1024px) { .card { padding: 24px; } }
         @media (min-width: 768px)  { .card { padding: 16px; } }
```

- **Effect:** at 1280 px the card now has 16 px, not 24 px. The user edited the md frame, and the lg and xl frames changed too. Nothing flags it, because the edit "worked" in the frame they were looking at.
- **Fix:** insert in order.
  - A `min-width` block goes before the first wider `min-width` block.
  - A `max-width` block goes before the first narrower `max-width` block.
  - A range (`min and max`) goes after the min-width block of its lower bound.
  - Keep reusing exact-match blocks.

### 2.2 Two breakpoint lists; the scope chip's is wrong for Tailwind apps (correctness, engine + editor)
- The size chip uses `appBreakpoints` (named, Tailwind-aware). The scope chip uses `discoverBreakpoints` (CSS widths only). Reproduced on scratch projects:

| Project | Scope chip gets | Writes | Result |
| --- | --- | --- | --- |
| Tailwind v3, `screens: { tablet: '900px', desktop: '1200px' }` | `[]` → Tailwind defaults sm…2xl | `md:p-4` on a 1280 frame | `screens` replaces the defaults, so **`md:` is not generated and the edit does nothing**. The size chip says "tablet". |
| Tailwind v4, `@theme { --breakpoint-tablet: 56.25rem }` | `[900]`, named "900" | `min-[900px]:p-4` | Works, but is not idiomatic: the code has `tablet:`. Every scoped edit adds arbitrary variants a reviewer will reject. |

- A v4 app that clears the defaults (`--breakpoint-*: initial`) gets the same problem as v3. `appBreakpoints` handles `initial`; `discoverBreakpoints` doesn't.
- **Fix:** serve **one breakpoint model** and use it in both chips and in the write. That model is `appBreakpoints`, extended with `direction: "min" | "max"` and `variant` (`tablet`, `md`, `min-[900px]`).
  - `/api/breakpoints` returns it, or the editor reads `/api/app/viewports` and keeps `/api/breakpoints` for the element's rule only.
  - `namedBreakpoints` stops guessing names from widths.

### 2.3 Desktop-first CSS gets mobile-first queries (correctness, editor + engine)
- `cssScope` always writes `(min-width: X)` for "and up", and `(min-width) and (max-width: next-1)` for "only" (`packages/editor/src/inspector/write.ts:45-52`).
- Many hand-written CSS apps are desktop-first: every query is `max-width`. Subframe exports desktop-first by default, with max-width screens ([Subframe docs](https://docs.subframe.com/learn/design-mode/responsive-design.md)); Webstudio's breakpoints are max-width based too ([Webstudio](https://docs.webstudio.is/university/foundations/breakpoints)).
- **Effect in such an app:**
  - A breakpoint read from `@media (max-width: 767px)` becomes the width 767 and is named "767".
  - "767 and up" writes `(min-width: 767px)`. At exactly 767 px, both that and the app's `max-width: 767px` block apply.
  - The file now mixes two styles of query.
- **Fix:**
  - Read the project's direction: count `min-width` vs `max-width` queries in its sheets. Tailwind is always mobile-first.
  - In a max-width project, offer "*tablet* and below" (`max-width: X`) and "*tablet* only" (`min-width: prev+1 and max-width: X`), and default to "this size and below".
  - Name `max-width: 767px` as the boundary 767/768, not as a 767 breakpoint "and up".
- This is exactly the model `breakpointScope.ts` had for #395. Port its idea into `scope.ts`, then delete the legacy file.

### 2.4 An edit in a dark frame writes to light (correctness, editor)
- `themeOf(_frame)` in `packages/editor/src/inspector/writeScope.ts:18-20` ignores the frame and returns `"light"`.
- FR-6 is built: frames carry `theme` (`packages/ui/src/editor2/hostFrames.ts:34-40`).
- So on a frame switched to Dark, the chip says "md · light". "Light only" then writes the light value, and the user sees no change in the frame they are editing.
- **Fix:** read the frame's theme from its facts. `system` resolves to the OS scheme, or to light when unknown.
- Small, but it lives in the same chip, so it belongs with §2.5.

### 2.5 No override indicator; per-size values can be flattened silently (product, editor)

What the tools users compare inspa with do:

| Tool | Cascade | Override shown as | Undo an override |
| --- | --- | --- | --- |
| Framer | Primary (desktop) flows down; edits on tablet or phone are overrides | Overridden properties highlighted (blue): values "that do not match with the Primary, and thus do not inherit changes" ([Framer Feb 2024 update](https://www.framer.com/updates/february-update-2024), [Breakpoint overrides](https://www.framer.com/dictionary/breakpoint-overrides)) | Click the label → **Reset Override** ([tutorial](https://www.framer.com/marketplace/tutorials/framer-breakpoints/)) |
| Webflow | Desktop is the base; it cascades down to smaller and up to larger breakpoints ([Breakpoints overview](https://help.webflow.com/hc/en-us/articles/33961260724243)) | Style indicators. Colours *unverified* (forum only). | Clear from the indicator |
| Subframe (code-backed, Tailwind) | Desktop base, max-width breakpoints | "An override indicator (pink dot) appears next to the property" | **Reset *Mobile* override** or **Apply to all breakpoints** ([docs](https://docs.subframe.com/learn/design-mode/responsive-design.md)) |
| inspa | Mobile-first (Tailwind), scope chip | **Nothing.** The field shows the value at the frame's size only. | Hand edit or the agent |

- **Seeing every size at once is now table stakes:**
  - Webflow shipped an expanded "Breakpoint canvas" on 2 Sep 2026, with every breakpoint side by side, and said it makes it easier "to review your AI agent's changes across devices" ([Webflow update](https://webflow.com/updates/see-every-breakpoint-while-you-edit)).
  - inspa's Spread sizes (FR-7) already does this with live code, which is a real advantage. It needs the override indicator to tell the user *why* the frames differ.
- **Agent-made breakpoints:** Framer's Agent generates "a first pass" of the tablet and mobile layouts, and the user reviews each breakpoint ([Framer Academy](https://www.framer.com/academy/lessons/making-a-site-responsive-using-agents)). inspa can do this better, because its output is real `md:` classes in the user's code. It needs the indicator for that review step.
- **Not found:** nothing public on Onlook's or v0's breakpoint handling. One third-party claim that v0 added preview resize is unverified.
- **E09 promise not kept:** E09 says "A value that already differs per size is never flattened without asking." The check exists, `flattens()` (`write.ts:67`), but it has **no production caller**: only `index.ts:260` and the tests.
  - So an All-sizes edit of `px-` on `px-2 md:px-4` only replaces `px-2`. The md value still wins above md. The user sees "nothing happened" on wide frames.
  - The inverse also happens: if the write path drops the `md:` class, the per-size value is lost without a word.
  - Either way, the user isn't told.

### 2.6 Container queries (later)
- Tailwind v4 has them built in:
  - `@container` on the parent; `@sm:` / `@md:` / `@max-md:` / `@sm:@max-md:` on the children;
  - named containers `@container/main` with `@sm/main:`;
  - sizes from `@3xs` 16rem to `@7xl` 80rem, set with `--container-*` ([Tailwind docs](https://tailwindcss.com/docs/responsive-design)).
- Plain CSS: `container-type: inline-size` with `@container (min-width: …)` is Baseline across browsers ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_queries)).
- Why it matters for inspa: components are reused at different widths in one screen (a card in a sidebar and in a grid). The viewport scope is wrong for those. "This card when it is narrow" is the scope designers actually mean.
- None of the compared tools offers container-query editing in its inspector. That makes it a differentiator, but not urgent.

## 3. Options

| Option | What | Pros | Cons |
| --- | --- | --- | --- |
| A. Fix trust only | §2.1–2.4 | Small. Removes every silent wrong write. | Users still can't see overrides. |
| **B. A + overrides (recommended)** | A, plus an override dot per field and Reset / Apply to all sizes, plus the flatten ask wired | Matches Framer and Subframe on the thing users rely on. Makes agent-made responsive edits reviewable. | One editor feature, plus a small engine read: which classes and rules set this property at which size. |
| C. B + container scope | Scope chip offers "this container" when the element sits in an `@container` (or a `container-type` rule) | Ahead of every compared tool | Needs container discovery in the overlay; the semantics are harder to explain. Do it after B has been audited. |
| D. Desktop-first default everywhere (Framer, Webflow and Subframe style) | Treat the widest frame as base | Familiar to Framer users | Fights Tailwind, which is mobile-first, so every edit would write `max-*` variants. Rejected: inspa writes the user's code, so it follows the code's direction (§2.3). |

## 4. Recommendation

Take **B** now, in four tickets (§6). Order: the engine fixes (1, 2) unblock the editor features (3, 4).

- Keep inspa's model: **the frame you edit in decides the scope**. That is Webflow's "edit at the breakpoint you're on", but with real frames side by side, and it is already built.
- Add what makes it trustworthy:
  - every write lands where the chip says, in the right cascade order;
  - the chip and the size chip agree on names;
  - the inspector shows which values this size overrides;
  - one click resets an override or applies it to all sizes.
- Then propose **C** (container scope) as a Later item in PM-Roadmap.
- Separately, a **"Make responsive" agent action** on a frame. The agent writes the narrower sizes as `md:`-style classes in one run, and the user reviews them in Spread sizes with the override dots. It reuses the agent, Spread and the indicator, so propose it after ticket 3 lands, as Framer's equivalent shows the demand. It is not ticketed here.

## 5. Risks
- **Reordering media blocks** in an existing file moves text, which conflicts with the "no churn" rule (`tokens-round-trip.md`). Mitigations:
  - only *new* blocks are placed; existing blocks never move;
  - a no-op round trip stays byte-identical.
- **Override read cost:** working out "set at which sizes" for CSS means matching the element's rules across every `@media` block. Mitigations:
  - restrict it to the element's own rule (`findElementRule`) and its file, as #395 does;
  - for Tailwind it is pure class parsing (`splitVariants`, `write.ts:55`).
- **Direction detection** can be ambiguous when a sheet has both query styles. Mitigations:
  - majority wins, ties go to mobile-first;
  - expose it in `inspa.config.json` (`"breakpoints": { "direction": "max" }`) so users can pin it.
- **Overlap with open tickets:**
  - #1255 ("scope chip only when it matters", AU-6) hides the chip when scope doesn't matter. Ticket 4's indicator is a separate field-level affordance and should reuse #1255's "matters" test: the element has per-size values.
  - #1450 (theme chip only with dark mode) doesn't conflict with ticket 3's theme fix.

## 6. Proposed tickets

1. **Scoped CSS writes keep cascade order (lane: engine, P1)**
   - Goal: `applyMediaRule` places a new `@media` block where the cascade needs it.
   - Acceptance:
     - a new `(min-width: 768px)` block is inserted before an existing `(min-width: 1024px)` block (the case above as a unit test);
     - a new `(max-width: 639px)` block goes after `(max-width: 1023px)`;
     - a range block follows its lower bound's min-width block;
     - an exact-match block is reused;
     - existing blocks never move, and a no-op apply is byte-identical;
     - e2e: in a CSS fixture, an md-only padding edit leaves the lg frame's padding unchanged.
   - Source: master doc › E09 Inspector › IN-3.

2. **One breakpoint model for both chips (lane: engine, P1)**
   - Goal: `/api/breakpoints` (or `/api/app/viewports`) serves named breakpoints with `direction` and `variant`, read by `appBreakpoints`, so the scope chip, size chip and writes agree.
   - Acceptance:
     - Tailwind v3 `screens: { tablet: '900px' }`: the scope chip reads "tablet", and an edit writes `tablet:p-4`, never `md:`;
     - Tailwind v4 `--breakpoint-tablet: 56.25rem` writes `tablet:`, not `min-[900px]:`;
     - `--breakpoint-*: initial` removes the defaults;
     - a CSS app with only `max-width` queries reports `direction: "max"`;
     - the unit tests cover all four;
     - the editor's `namedBreakpoints` no longer guesses names from widths. That is an editor follow-up in ticket 3: comment on its ticket.
   - Source: master doc › E04 Frames › FR-5; E09 › IN-3.

3. **Scope chip follows the frame's theme and the app's direction (lane: editor, P2; Depends on ticket 2)**
   - Goal: the chip and its writes match what the frame shows.
   - Acceptance:
     - a dark frame's chip reads "md · dark", and "Dark only" writes `dark:` / the dark theme block;
     - in a max-width CSS app, the menu offers "*tablet* and below" and "*tablet* only" and writes `max-width` queries; the default is the frame's size and below;
     - breakpoint names come from the served model;
     - delete `packages/ui/src/breakpointScope.ts`, moving `parseScopeInfo` to wherever `/api/breakpoints` is parsed;
     - Playwright: on a Tailwind fixture and a desktop-first CSS fixture, edit in a dark md frame and show the resulting diff.
   - Source: E09 › IN-3, E04 › FR-6.

4. **Per-size override indicator, Reset and Apply to all sizes (lane: editor, P2; Depends on ticket 2)**
   - Goal: every Design-tab field shows whether its value at this frame's size is set here, inherited from a smaller size, or overridden at a larger one. One click resets it or applies it everywhere. The E09 flatten ask is wired.
   - Acceptance:
     - an element with `px-2 md:px-4` in an md frame shows the padding field with an override dot (kit token, light and dark);
     - its menu has **Reset md override** (removes `md:px-4`, frame shows 2) and **Apply to all sizes** (writes `px-4`, removes `md:px-4`), each one Undo step;
     - an All-sizes edit of a family with per-size values asks first, using `flattens()`: "Padding differs at md and lg. Replace them, or change base only?";
     - CSS projects: the same, using the element's rule inside `@media` blocks;
     - Spread sizes shows the dot on the frames whose value differs;
     - polish evidence per POL-Feel;
     - reuse #1255's "matters" test.
   - Source: E09 › IN-3 ("never flattened without asking"); V3-07 header; competitor table §2.5.

5. **Container scope (lane: editor + engine, P3, propose for Later; Depends on ticket 4)**
   - Goal: when the selection sits inside a query container (Tailwind `@container` or CSS `container-type`), the scope chip offers "this container ≥ @md". The write is `@md:` or `@container (min-width: …)`.
   - Acceptance:
     - the overlay reports the nearest container and its width;
     - the chip offers the container's sizes from `--container-*`;
     - the write and the indicator work as in ticket 4;
     - a fixture with the same card in a sidebar and in a grid shows the edit only where the container is wide.
   - Source: this report §2.6; product to spec it on PM-Specs before ticketing.
