# __PROJECT_NAME__

An HTML/CSS design project, started with inspa. No build step and no framework: open it in the
inspa app (or run `npx inspa` in this folder) and every page is on the canvas.

- `index.html`, `pricing.html`: the pages. Add a page by adding an `.html` file here.
- `styles/tokens.css`: the design system, as CSS custom properties. Use `var(--…)` everywhere else.
- `styles/base.css`: element defaults and layout helpers.
- `styles/components.css`: one block per partial.
- `components/`: partials. A page puts one in with
  `<html-include src="components/button.html" data-label="Buy"></html-include>`; `{{label}}` in
  the partial is the value. The comment on its first line (`@component Name: what it is`) names it
  for the engineers.
- `scripts/include.js`: the twenty lines that make `<html-include>` work in any browser.

**Send to engineers** (in inspa, or `npx inspa handoff`) writes a hand-off package to
`handoffs/<date>-<slug>/` (HANDOFF.md, screenshots, token diff, component inventory, tokens as JSON
and Tailwind), commits it, and opens an issue in the engineers' repository.
