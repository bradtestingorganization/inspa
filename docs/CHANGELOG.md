# Changelog

What changed for people using inspa, one section per day (UTC).

## 2026-12-12

- **Bring back what you didn't pick:** an option you passed over in a ×3 can be brought back, or picked instead of the winner, each as one undo step. Explorations now outlive the session, listed under Earlier explorations, and a mix keeps every option as a rejected draft you can return to.
- **Drafts get closer to code:** drafts speak your project's tokens, and Make it real snaps them onto those tokens and tells you what it left. Drawn layers get handles, snapping and smart guides, can carry hover and press motion that plays live, and undoing Make it real puts the drawing back.
- **Motion in the inspector:** a Motion section edits transitions, easing and state styles, pins a state such as Press to see it live, and writes the result into your CSS, CSS modules, Tailwind or inline styles.
- **Tokens and components:** inspa reads and writes Tailwind v4, CSS variables and token JSON without churning your files, shows where each token is used, and a component catalogue lists every component's props, variants and the screens that use it.
- **History and the inspector explain themselves:** scrubbing History edges and pictures the frame that changed and dims the rest, and the inspector says how many elements an edit will change and where they are used.
- **A steadier canvas:** the camera only moves when you ask; opening a project fits once, and finding a new screen, reloading or the pages bar no longer jump the view. Frames waiting on their first picture show a skeleton, then fade in.
- **Frames tell you when something is wrong:** a Build broken banner with Show and Fix it, an App stopped banner with Restart app, and frame status that follows sign-in redirects, error boundaries and Turbopack updates. Each frame's states come with a small picture.
- **Getting started:** inspa uses the Claude Code you already have, or offers to get it; you can try it on a sample app from the launcher; the desktop app can install the `inspa` command; and Next 16 on Turbopack is supported. You can send feedback and crash reports, and nothing is sent without asking.

## 2026-12-11

- **Prompt with nothing selected:** you can now type a prompt with nothing on the canvas selected. inspa plans from your real pages and layout, sends any image you drop in, and works the same with Claude Code, Codex and Cursor. An app with no routes still gets the change.
- **Screens are routes:** Make it real can turn a drawing into a new routed page (Next App and Pages routers, TanStack file routes) or replace the screen it explored, as one undo step. On a plain HTML/CSS site it writes a new `.html` page with your shared sections and can add it to the menu.
- **Make this ×3 on a drawing or a screen:** three lo-fi takes land as one explore set. The ones you don't pick fold into a pile chip beside the winner, and you can unfold them again.
- **Selection matches the design:** corner handles, plain-drag marquee, a count of "like this" elements and a Locked chip. Enter presses a selection-bar button, and Esc steps out one level inside a component.
- **A steadier camera:** opening the inspector or a panel, or hiding them with ⌘\, no longer pushes the frames you're working on out of view.
- **History reads better:** a change's style is described in words with token names, the Code view shows the side-by-side diff, Restore or Undo scrolls to the new card, and a second Restore waits for the first to finish.
- **Getting started:** the launcher opens Create React App, webpack and config-less Vite apps, asks for the address when it can't find where your app runs, and you can sign your agent in from inside inspa.
- **Sturdier:** inspa stays up when your dev server exits, a step that breaks the build or types is stopped before it lands, and Drafts on Home can be renamed, duplicated or thrown away with a 30-day restore.

## 2026-12-10

- **Attach to a live preview:** point inspa at a remote https preview of a React 19 app and selections on the canvas now resolve to the right place in your local copy of the code.
- **Clashing runs:** when two runs change the same thing, the clash card's "Keep yours" and "Combine" now start the run again with your pick, and "Send back" returns it with a note.
- **Reset to main asks first:** resetting a surface to main now shows a confirm before throwing work away, and the surfaces popover and context menu are complete.
- **Sturdier local server:** oversized requests are refused cleanly, and run controls and scratch images go through the new server.
- **Smarter Figma import:** importing a Figma frame now maps more layers to your own components, matching by name and shape (a "CTA" layer finds your PayButton) and following Code Connect links into published Figma libraries. Unsure matches are listed for you instead of guessed.
