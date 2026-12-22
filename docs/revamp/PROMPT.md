# Revamp Inspa to the new design

You are the lead. I'm the founder and I'm here, so talk to me directly. Turn the app in this repo into the app shown in `docs/revamp/design`, using subagents, and don't stop until the checks at the end pass on a real app.

This is mostly deleting, moving and restyling, plus a few new screens. The engine works. The interface has too much in it and falls apart on apps that aren't our own sample.

## Rules that replace the ones in CLAUDE.md

CLAUDE.md, `docs/company.md`, `docs/ownership.md` and `.claude/skills` describe the old setup of unattended agents. For this job:

- No tickets, lanes, `tools/board.py` or master doc. The old master doc is out of date. `docs/revamp/design` is the only design.
- Work on one branch, `revamp`, from fresh `origin/main`. Push it and open one draft pull request into `main`. Never push to `main` and never merge. I merge.
- These still apply: never commit anything shaped like a password or key, never fake a result, no servers left running, and tests never call a real agent, GitHub or Stripe (`INSPA_AGENT=fake`).
- A hook blocks edits to CLAUDE.md, `.claude/` and two docs unless the session was started with `INSPA_FOUNDER=1`. If it blocks something I approved, tell me instead of working around it.
- Build on this repo. Don't copy code from Antidraw or any other product.

## Read first

- `docs/revamp/design/INDEX.md` lists all 48 screens by area. `design/screens/*.png` shows each one. `design/source/*.dc.html` and its CSS files hold the exact sizes, colors, spacing and words.
- `docs/revamp/today/*.png` shows the app now.
- Ledgerly in the pictures is sample content. Build the interface around it, not the invoices.

## What I know about today's app

Checked on 22 December at commit 7202524, with the fake agent, on `examples/ledgerly` and on shadcn-admin (a real app, pinned in `scripts/compat/real-world.json`).

Works, so keep it:
- Opening a project, finding its pages, the live page, and the local proxy that needs no setup in the user's app.
- Selecting an element, and editing by hand. On shadcn-admin, changing a heading changed exactly one line in the right file.
- An agent run, landing its change, history, and the send dialog opening.
- The visual style. It is already the right one.

Broken, so fix these first:
1. **The overview is blank on a real app.** All 23 pages of shadcn-admin stay white boxes with a name, even after 60 seconds. `packages/editor/src/lod.ts` draws plain blocks below 15% zoom (`BLOCK_BELOW`), and a real app always opens below that.
2. **The layout collapses into one tall column** a few seconds after opening, and the zoom drops to 4%. `packages/editor/src/flow/arrange.ts` puts every page the sidebar links to in the same column. The design is a simple grid of pages.
3. **Clicking an element right after entering a page doesn't always select it.** It took a second try on shadcn-admin.
4. **After a text edit, things are out of date.** The panel still shows the old text, and the selection outline splits into pieces.
5. **The send dialog's layout is off.** See `today/4-send-dialog-layout.png`.
6. **A question about `/errors/:error` covers the canvas** the moment a project opens. Ask only when I open that page.

Size: the interface is about 105,000 lines in two layers, `packages/editor` and `packages/ui`. `packages/ui/src/editor2` is only a bridge between them.

## Where things go

**Keep and reuse:** `packages/core` (edits, routes, tokens, sessions, handoff, prototypes), `packages/protocol`, `packages/agents`, `packages/overlay`, `packages/vite-plugin`, `packages/next`, the proxy and MCP server in `packages/cli`, and the theme in `packages/kit`.

**Move or restyle:**
| Today | In the design |
| --- | --- |
| Sessions sheet (`editor/src/sessions`, `core/src/session`) | Designs: the switcher in the top bar, New design, Compare |
| Composer at the bottom (`editor/src/composer`) and runs (`editor/src/runs`) | The chat panel on the left, with a list of chats |
| Tool buttons inside the composer | Their own bar at the bottom: Move, Edit, Comment, Draw |
| Screens panel | Pages tab |
| Library panel (`editor/src/panels`) and `editor/src/system` | Library tab: overview, one component, colors |
| Explore drafts (`editor/src/drafts`, `core/src/prototypes.ts`) | Prototypes, and Add to app |
| Send to dev (`editor/src/sheets/HandoffSheet.tsx`, `core/src/handoff.ts`) | Create PR |
| Comments (inside `editor/src/people`) | Comments tab. Keep comments, drop the live-people parts |
| Home, launcher and new project (`ui/src/launcher`, `editor/src/home`) | Home, New project, Opening, App won't start |

**New:** a lasting chat panel, focus on one page with sizes and states, picking one or several pages, the component page, finding repeated parts, and adding a library. Check `packages/core` before writing any of them, because parts already exist (`edit/extract-component.ts`, `component-catalogue.ts`, `system-audit.ts`, `tokens-write.ts`).

**Remove from the app unless a screen in the design needs it:** Figma import, HTML, Webflow and Shopify export, presentation mode, flow recording, crit, live cursors and people, Inspa Cloud in the editor, stress tests, the Checks panel, the Layers panel, and leftover "explore" screens. Delete the code, tests, styles and settings together. No hidden flags and no commented-out code.

**Leave for later:** Share a prototype (`Share`), Send only one page (`PROne`), and anything that needs hosting. Don't show buttons for them.

## How to work

You plan, hand out work, review and merge into `revamp`. Subagents do the building.

- Run at most 4 at once, each in its own git worktree, each owning folders nobody else touches. Only you change shared files: `package.json`, the lockfile, `packages/protocol`, the app shell, and shared stores.
- Tell each subagent: its screens (picture and source paths), its folders, the existing code to reuse, the checks it must pass, and what is out of scope. It knows nothing you don't tell it.
- Each reports back in 10 lines or fewer: what changed, a screenshot of each screen running on shadcn-admin, tests run, and anything not working. Look at the screenshots yourself next to the design before merging.
- Prefer deleting to rewriting. If a subagent wants a new abstraction, a new dependency or a second way to do something, the answer is no unless you can say why.

**Step 0, you alone.** Create the branch. Write one script, `scripts/look.mjs`, that starts Inspa on a throwaway copy of an app, walks through it in a real browser, and saves a screenshot of each step. Run it on both apps for a "before" set. Write `docs/revamp/PLAN.md`: every screen in the design, the code it comes from, and the full delete list with line counts. Then **stop and show me the delete list in one message.** Also ask me there about two things: whether to keep support for plain HTML and CSS projects, and whether to replace CLAUDE.md with a short version for this new way of working. After I answer, carry on without stopping.

**Step 1, fix.** The six broken things above, one or two subagents. Nothing else starts until the overview works on shadcn-admin.

**Step 2, delete.** One subagent, one area per commit, running the app after each. Not in parallel, because everything touches the same files.

**Step 3, the shell.** One subagent: top bar, left panel with Chat, Pages, History and Library, bottom tool bar, right panel with Design, Comments and Code, light and dark. Merge it before any screens start. Fold `packages/ui/src/editor2` into it if that's simple; otherwise tell me why not.

**Step 4, screens, up to 4 subagents at a time.** Finish the first group before starting the second.
- First: Edit (`Inspect`, `Edits`, `Comments`, `Code`). Chat (`Canvas`, `Working`, `Chats`, `Versions`). Designs and pages (`Designs`, `NewDesign`, `Compare`, `Select`, `Focus`, `Pages`, `History`). Send (`PR`, `Sending`, `Done`, `NoGit`).
- Second: Start (`Home`, `NewProject`, `Opening`, `CantStart`, `OpenPage`, `Agents`, `Settings`). Prototype and Draw (all but `Share`). Library (all eight).

**Step 5, check.** A new subagent that built none of it uses the app as a designer would, on both apps, and goes through the list below. It reports failures and doesn't fix them. Send each to a fixer, then check again with another fresh subagent. Repeat until a full pass finds nothing.

## Done means all of this works on shadcn-admin, in a real browser

Passing tests isn't enough. Almost 2,000 engine tests were passing while the overview was blank.

1. Open the project. Every page shows its real picture, in a grid that fits the window, within 15 seconds of the canvas appearing. Nothing moves afterwards.
2. One click selects an element. Text, color, spacing and corner edits each change only the right lines, show at once, and undo one at a time.
3. Pick one page, ask the agent for a change, and only that page changes. If the change needs a shared component, it asks first: only here, or everywhere.
4. Make a second design. Switch between the two, compare them, and neither has the other's changes. My own branch and unsaved work are untouched.
5. Open just one page. The others don't load. Change its size and state.
6. Ask for a prototype. It runs on top of the real pages and stays out of the pull request. Add it to the app, and it becomes normal code in the right files.
7. The library shows the app's real components and colors. Changing the main color changes every page.
8. Create a pull request against a throwaway local remote. It holds only this design's changes, with before and after pictures.
9. Every built screen, light and dark, matches its picture in layout, spacing and words. List anything that differs and why.
10. No console errors, no dead buttons, no leftover screens from the old app. Build, lint, type checks and tests pass.

Run 1, 2, 3 and 8 on one Next.js app from `scripts/compat/real-world.json` too, and tell me what fails there.

Use the fake agent for all of this. When everything passes, ask me before one run with the real Claude agent, because it uses my account.

## Talking to me

After each step, send me a few plain sentences: what works now, what doesn't, and 2 to 4 screenshots. If something in the design can't work as drawn, say so and suggest the closest thing that can. Don't quietly skip it.

At the end, tell me what was removed, how many lines the interface went from and to, what isn't done, and how to try it myself.

Start with step 0.
