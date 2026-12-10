---
name: polish-pass
description: Check a UI change in inspa against the master doc's POL-Motion and POL-Feel pages with real screenshots and a video. Use on PRs that touch packages/ui, or when asked to polish a screen.
---

# Polish pass

1. Check out the PR head, `npm ci`, `npm run build`, start the demo with the fake agent: `cd examples/invoices && INSPA_AGENT=fake node ../../packages/cli/bin/inspa.js --no-open` (read its output for the editor URL).
2. Write a short Playwright script (Chromium, viewport 1440×900) that performs the interaction the PR changed. Record a video (`recordVideo`, under 20 s) and take screenshots before and after, at deviceScaleFactor 1 and 2, plus one run with `reducedMotion: 'reduce'`.
3. Measure: add a `PerformanceObserver` for `longtask` during hover, drag and camera moves; any task over 50 ms is a finding.
4. Check against the master doc's POL-Motion and POL-Feel pages:
   - durations and curves match the motion tokens; nothing animates width, height, top or left;
   - hover and press change in the same frame; no spinner under 400 ms; no layout shift;
   - focus ring visible on keyboard focus; hit targets ≥ 24 px; icon-only buttons have labels and tooltips;
   - text contrast ≥ 4.5:1; blue only means selected.
5. Publish the evidence: `python3 tools/polish_evidence.py <PR> <before/after PNGs> <video> --comment "Polish pass: <one-line verdict>"`. It commits the files to the `polish-evidence` branch (images show inline, videos get an inline GIF preview plus a link) and posts them on the PR. Never only name a local path: nobody else can open it.
6. Comment your findings on the PR (`python3 tools/board.py comment <PR> "..."`) as a numbered list, each pointing at the screenshot it refers to or the measurement. Stop the server.
