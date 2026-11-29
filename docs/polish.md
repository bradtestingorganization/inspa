# Polish: motion and feel

> Mirror of the "Polish" pages of the inspa master doc. The master doc wins.

Input is answered at once; animation explains the result. One easing family, transform and opacity only, every animation interruptible, none of it blocks the next click. Reduced motion keeps the meaning and drops the movement.

## Motion tokens (add to the inspa tokens)
```css
--dur-instant: 0ms; --dur-1: 80ms; --dur-2: 140ms; --dur-3: 220ms; --dur-4: 320ms; --dur-settle: 600ms;
--ease-out: cubic-bezier(.2, .8, .2, 1);
--ease-in-out: cubic-bezier(.65, 0, .35, 1);
--ease-exit: cubic-bezier(.4, 0, 1, 1);
/* springs (Motion): camera { stiffness: 260, damping: 32 }, cursor { 500, 40 }, pick { 320, 30 } */
```

## Every moment
| Moment | What moves | Time | Curve | Rule |
| --- | --- | --- | --- | --- |
| Hover, press | outline, fill | 0 ms | none | same frame as the pointer; never animate a hover |
| Select | box travels from the last selection; handles fade in | 140 / 80 ms | ease-out | from nothing selected: appears at once |
| Selection chip | rides with the box; label crossfades | 80 ms | linear | width changes are instant |
| Menus, popovers | scale .97→1 + fade from the trigger corner | 80 / 60 ms | ease-out | a second menu while one is open: no animation |
| Dialogs | rise 8 px + fade; backdrop fades | 220 ms (close 140) | ease-out | Escape never delayed |
| Panels | slide; camera shifts so the focused screen stays put | 220 ms | ease-in-out | animate the camera, not the canvas layout |
| Focus a screen (F) | camera flies: out a little, travel, in | 280–520 ms | spring | longer for farther; any input cancels it |
| Wheel/pinch zoom | camera about the pointer | direct | none | follow exactly; keep trackpad momentum |
| Frame loads | skeleton in the frame's last colour (its own ground, not the editor's chrome, in every editor theme), breathing, never a sweeping shimmer; then crossfade | 120 ms (breathe 1.8 s) | linear | never a white flash; skeleton only after 300 ms |
| Direct edit | value applies in the frame at once; file follows | 0 ms | none | on HMR confirm nothing moves; failed write springs back with a note |
| Agent working | an aura, never a comet or a stripe (DS-Canvas, 29 Nov): soft spark blooms (`--spark-1/2/3`) with a hairline edge drift through the three colours on the held element; the chip names the agent in plain ink; a generating frame's skeleton breathes (opacity 65→100%) inside the aura; the top-bar mark's spiral line winds from a fixed centre (stroke-dashoffset, in from the centre and back), spark-coloured, then settles to ink; the mark never spins as a whole. The run card's ring still turns 1.6 s a lap (`runs.css` `.e-ring`, not yet reviewed against the aura rule) | aura 3.2 s alternate / breathe 1.8 s alternate / wind 2.4 s (`--agent-*`, `agent` in `@inspa/kit/motion`) | ease-in-out | only while a run holds it; reduced motion: a still aura, still bars, a still spark spiral |
| Agent lands | the aura fades out (320 ms, `--agent-aura-out`); the blue wash settles on exactly what changed; step slides into History | 320 ms / 600 ms | ease-out | once per landing; the fade and the wash compose |
| Options arrive | each frame rises and fades | 220 ms, 40 ms apart | ease-out | as each finishes |
| Pick an option | pick moves into the original's place; others fold and fade | 320 / 220 ms | spring | FLIP |
| Undo, redo | reverse of what it undoes; neutral wash | 220 ms | ease-out | undo feels faster than doing |
| Drag to reorder | lifted item gets sh-2; neighbours make room | 180 ms | ease-out | dragged item follows the pointer with no lag |
| Teammate cursors | drawn every frame, eased between updates | per frame | spring | never teleport |
| Toasts | rise 12 px + fade | 220 ms | ease-out | pause timer on hover; never cover the omnibar |
| Hand-off sent | the spark burst (`motion.ts`) | 900 ms | ease-out | the one celebration; once per PR |

Build: CSS transitions with tokens; WAAPI for one-offs; Motion (motion.dev) only for springs, FLIP and the camera; camera and cursors write transforms outside React on requestAnimationFrame; lint flags transitions on width/height/top/left; `prefers-reduced-motion` read once into the view store.

## Feel checks for every screen
- Scrub any number by dragging its label; arrows step 1, shift 10; spacing snaps token to token.
- Double-click text to edit in place; Esc keeps, ⌘Z reverts. Hold ⌥ to measure. Enter/⇧Enter/Tab walk the tree. Space-drag pans.
- Hairlines at 1/zoom; tabular numbers; no layout shift; one icon set and stroke; meaningful cursors; blue means selected only.
- Acknowledge every click within 100 ms; no spinner under 400 ms (then a skeleton shaped like the result); agents show a plan or first step within 1 s; optimistic edits roll back visibly.
- Every panel has empty (one action), loading and actionable error states; tooltips show shortcuts; ⌘K finds every command.
- Speed: warm agent session; snapshot tiles at far zoom, at most 8 live frames; preload neighbours; overlay bundle size budget; hover hit-testing from a cached box tree; daemon start < 1 s.

## The loop
Every UI PR includes before/after screenshots and a short Playwright video of the interaction, published with `python3 tools/polish_evidence.py <PR> <files> --comment "..."` (they live on the `polish-evidence` branch and show inline on the PR). e2e checks no long task > 50 ms during hover, drag and camera moves. The polish-reviewer agent compares screenshots with the master doc screens. Anything that feels off goes on the kit lane's area ticket.

Not polish: animation that hides waiting, bounce or decorative motion in the tools, celebrations on every action, a pass at the end.
