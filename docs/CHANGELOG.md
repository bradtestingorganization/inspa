# Changelog

What changed for people using inspa, one section per day (UTC).

## 2026-12-10

- **Attach to a live preview:** point inspa at a remote https preview of a React 19 app and selections on the canvas now resolve to the right place in your local copy of the code.
- **Clashing runs:** when two runs change the same thing, the clash card's "Keep yours" and "Combine" now start the run again with your pick, and "Send back" returns it with a note.
- **Reset to main asks first:** resetting a surface to main now shows a confirm before throwing work away, and the surfaces popover and context menu are complete.
- **Sturdier local server:** oversized requests are refused cleanly, and run controls and scratch images go through the new server.
- **Smarter Figma import:** importing a Figma frame now maps more layers to your own components, matching by name and shape (a "CTA" layer finds your PayButton) and following Code Connect links into published Figma libraries. Unsure matches are listed for you instead of guessed.

