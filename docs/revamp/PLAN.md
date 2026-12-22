# Revamp plan

Baseline, commit 7202524f: the interface is **105,728 lines** (`packages/editor` 69,598, `packages/ui` 36,130), plus 39,499 lines of its own unit tests.
"Before" pictures: `node scripts/look.mjs ledgerly` and `node scripts/look.mjs shadcn-admin` on that commit.

## Two things the engine does not do yet

1. **Designs are not separate today.** Every session shares the user's working folder, and switching rewrites files there (`core/src/session/session.ts`, `switchSession`). The design promises that other designs, the user's branch and unsaved work stay untouched, and Compare needs two designs running at once. Plan: each design gets its own git worktree, branch and dev server, using what `core/src/variants.ts` already does for options, with the session's root pointed at that worktree. "Original app" stays the user's folder, read-only. This comes before `Designs`, `NewDesign` and `Compare`.
2. **Chats are lost on restart.** `cli/src/thread.ts` keeps them in memory. They need saving under `.inspa/`, by design.

## Step 1, fixes

| # | Problem | Where |
| --- | --- | --- |
| 1 | Overview blank below 15% zoom | `editor/src/lod.ts` (`BLOCK_BELOW`, `planDetail`), `detail.ts`, `cli/src/frame-snapshots.ts` |
| 2 | Layout collapses and moves | `editor/src/flow/arrange.ts`, `useArrange.ts`, `ui/src/editor2/hostPages.ts` (link scan) |
| 3 | First click after entering a page does not select | `editor/src/overlay/OverlayLayer.tsx`, `overlay/src/client.ts` |
| 4 | Panel text and outline stale after a text edit (three 409 answers go with it) | `overlay/useDirectEdit.ts`, `inspector/`, `/api/text` |
| 5 | Send dialog layout | `editor/src/sheets/HandoffSheet.tsx`, `kit/handoff.css` |
| 6 | `/errors/:error` question on open | `editor/src/flow/PagesBar.tsx` |
| 7 | **New:** on Windows, Inspa attaches a project to another project's dev server on the same port | `cli/src/attach/find.ts` (`checkServer`): with no owner lookup it accepts any server of the same framework. `servesThisRoot` already proves the folder for Vite apps |

## Screens

| Screen | Comes from |
| --- | --- |
| Home, OpenPage | `editor/src/home/HomeSheet.tsx`, `ui/src/launcher/screens/recents`, `cli/src/home-api.ts` |
| NewProject | `ui/src/launcher/screens/new-project`, `cli/src/launcher/starter.ts`. New: color, corners, lettering |
| Opening, CantStart | `ui/src/launcher/steps`, `OpenProgress.tsx`, `DevServerCard.tsx`, `cli/src/diagnose` |
| Agents | `editor/src/settings`, `cli/src/agent-sign-in.ts`, `init-agent.ts`, `launcher/github-auth.ts` |
| Settings | `editor/src/settings/SettingsSheet.tsx` |
| Canvas | `editor/src/Canvas.tsx`, `Minimap.tsx`, `EmptyCanvas.tsx` |
| Designs, NewDesign | `editor/src/sessions`, `core/src/session`, `core/src/variants.ts` (worktrees) |
| Compare | `editor/src/surfaces/compare.tsx`, `core/src/compare-base.ts`. New: the "What's different" table and Copy |
| Select | `editor/src/overlay/ElementMarquee.tsx`, `core/src/screen-scope.ts`, `core/src/designer-scope.ts`. Without "Send only this" (later) |
| Focus | `editor/src/focus.ts`, `frames/SizeChip.tsx`, `StateChip.tsx`, `core/src/frame-states.ts` |
| Pages | `editor/src/panels/ScreensPanel.tsx` |
| Inspect, Dark | `editor/src/inspector`, `editor/src/overlay`, `kit/tokens-dark.css` |
| Edits | `ui/src/editor2/hostEdits.ts`, `ChangeUndo.tsx`, `core/src/session` (`dropStep`, `resetToStart`) |
| Working | `editor/src/runs`, `composer/DecideStrip.tsx`, `core/src/guardrails/ask-first.ts` |
| Versions | `core/src/variants.ts`, `variants-combine.ts`, `editor/src/runs` options |
| Comments | `editor/src/people` (pins, threads), `core/src/session/notes.ts` |
| Code | `editor/src/inspector/CodeTab.tsx`, `core/src/edit/diff.ts` |
| History | `editor/src/history`, `core/src/session/turns.ts` |
| Chats | `cli/src/thread.ts`. New: saved to disk, a list, search |
| Stages, NewProto, Proto, ProtoMore | `editor/src/drafts`, `core/src/prototypes.ts`, `draft-*.ts`, `cli/src/explore-prompt.ts` |
| Play, Link | `editor/src/flow/ConnectorLayer.tsx`, `connectors.ts`, `core/src/connectors.ts`, `inspector/motionModel.ts`. Without Share (later) |
| AddApp, Added | `core/src/prototypes.ts` (`promotePrototypesInTree`), `route-wire.ts` |
| Draw, Drawn | `editor/src/scene`, `core/src/draft-sketch.ts`, `cli/src/sketch-drafts-api.ts` |
| System, Tokens | `editor/src/system/SystemSheet.tsx`, `core/src/tokens-write.ts`, `token-usage.ts`, `component-catalogue.ts` |
| Component | `core/src/component-preview.ts`, `component-catalogue.ts`, `controls.ts` |
| Insert | `editor/src/panels/libraryDrag.ts`, `core/src/edit/insert.ts` |
| MakeComp | `core/src/edit/extract-component.ts` |
| Found | `core/src/system-audit.ts`, `guardrails/rebuilt.ts`. New: grouping the repeats and swapping them |
| NewComp | An agent run, plus `component-preview.ts` |
| SystemAdd | New. Nothing in core adds a library today |
| PR, Sending, Done, NoGit | `editor/src/sheets/HandoffSheet.tsx`, `core/src/handoff.ts`, `session/handoff.ts`, `session/shots.ts` |
| Parts | `packages/kit` |
| Share, PROne | Later. No buttons for them |

## Delete list

Whole files only. More goes from inside files that stay (settings, commands, styles, the bridge in `ui/src/editor2`).
Most other browser tests in `e2e/` (190 files, 51,213 lines) drive today's screens: each area's tests are deleted or rewritten with it.

| Area | Code | Tests |
| --- | ---: | ---: |
| Figma import | 1,351 | 1,505 |
| HTML, Webflow and Shopify export | 2,606 | 1,923 |
| Presentation mode and crit | 1,477 | 0 |
| Flow recording and the Flows panel | 1,199 | 1,140 |
| Inspa Cloud in the editor | 1,116 | 2,229 |
| Live cursors and people | 2,638 | 1,863 |
| Stress tests | 585 | 239 |
| Checks panel and the design critics behind it | 4,052 | 2,198 |
| Layers panel | 814 | 50 |
| Leftover explore screens | 1,230 | 4,580 |
| Client guests and client workspaces * | 2,323 | 2,727 |
| Share links and hosted snapshots * | 2,207 | 1,459 |
| Import sheet * | 1,018 | 0 |
| Feedback form and Write a ticket * | 1,583 | 1,363 |
| Open a PR from Home, data-gap chips, Check in Chrome, per-page theme, dictation, element locks * | 2,441 | 1,667 |
| **Total** | **26,640** | **22,943** |
| QUESTION 1: plain HTML and CSS projects | 1,603 | 1,608 |
| QUESTION 2: the unattended-agent setup | 9,670 | 7,283 |

\* Not on the founder's list; no screen in the design needs it. Of the total, 12,778 lines are interface code (`packages/editor`, `packages/ui`).

### Files

**Figma import**

- `packages/agents/src/figma-tools.ts` 13
- `packages/cli/src/figma-api.test.ts` 256
- `packages/cli/src/figma-api.ts` 169
- `packages/core/src/figma-import.test.ts` 638
- `packages/core/src/figma-import.ts` 619
- `packages/core/src/figma-tokens.test.ts` 412
- `packages/core/src/figma-tokens.ts` 452
- `packages/core/src/figma.test.ts` 199
- `packages/core/src/figma.ts` 98

**HTML, Webflow and Shopify export**

- `e2e/html-export-menu.spec.ts` 107
- `e2e/html-export-web-components.spec.ts` 153
- `e2e/html-export-webflow.spec.ts` 133
- `e2e/html-export.spec.ts` 108
- `packages/cli/src/routes/static-export.test.ts` 83
- `packages/cli/src/routes/static-export.ts` 43
- `packages/cli/src/static/export-cli.test.ts` 59
- `packages/cli/src/static/export-cli.ts` 87
- `packages/core/src/html-export/export-cli.ts` 39
- `packages/core/src/html-export/export.test.ts` 89
- `packages/core/src/html-export/export.ts` 101
- `packages/core/src/html-export/sections.test.ts` 118
- `packages/core/src/html-export/sections.ts` 145
- `packages/core/src/html-export/shopify.test.ts` 173
- `packages/core/src/html-export/shopify.ts` 407
- `packages/core/src/html-export/site.test.ts` 271
- `packages/core/src/html-export/site.ts` 330
- `packages/core/src/html-export/web-components.test.ts` 122
- `packages/core/src/html-export/web-components.ts` 282
- `packages/core/src/html-export/webflow.test.ts` 184
- `packages/core/src/html-export/webflow.ts` 428
- `packages/core/src/html-export/zip.test.ts` 72
- `packages/core/src/html-export/zip.ts` 137
- `packages/editor/src/export/ExportMenu.tsx` 76
- `packages/editor/src/export/ExportSheet.tsx` 180
- `packages/editor/src/export/files.ts` 54
- `packages/protocol/src/commands/static-export.test.ts` 23
- `packages/protocol/src/commands/static-export.ts` 46
- `packages/ui/src/editor2/exportHost.test.ts` 102
- `packages/ui/src/editor2/exportHost.ts` 60
- `packages/ui/src/modes/exportMenu.test.ts` 126
- `packages/ui/src/modes/exportMenu.ts` 191

**Presentation mode and crit**

- `packages/editor/src/crit/CritSheet.tsx` 274
- `packages/editor/src/crit/model.ts` 303
- `packages/editor/src/flow/FlowPlay.tsx` 2
- `packages/editor/src/present/ChangedChip.tsx` 30
- `packages/editor/src/present/Peek.tsx` 63
- `packages/editor/src/present/Present.tsx` 200
- `packages/editor/src/present/ReportSheet.tsx` 142
- `packages/editor/src/present/Tools.tsx` 79
- `packages/editor/src/present/changed.ts` 114
- `packages/editor/src/present/host.ts` 35
- `packages/editor/src/present/present.css` 38
- `packages/editor/src/present/presentSrc.ts` 34
- `packages/editor/src/present/report.ts` 103
- `packages/editor/src/present/targets.ts` 23
- `packages/ui/src/editor2/hostPresent.ts` 37

**Flow recording and the Flows panel**

- `e2e/editor-flow-record.spec.ts` 116
- `e2e/flow-options.spec.ts` 196
- `e2e/kit-flow-options.spec.ts` 153
- `packages/editor/src/flow/FlowRecorder.tsx` 141
- `packages/editor/src/flow/recorder.test.ts` 53
- `packages/editor/src/flow/recorder.ts` 63
- `packages/editor/src/panels/FlowsPanel.tsx` 354
- `packages/editor/src/panels/flowsPanel.test.ts` 49
- `packages/kit/flow-options.css` 364
- `packages/kit/test/fixtures/flow-options.html` 209
- `packages/kit/test/flow-options.test.ts` 120
- `packages/ui/src/editor2/hostFlows.test.ts` 127
- `packages/ui/src/editor2/hostFlows.ts` 85
- `packages/ui/src/flowReportModel.test.ts` 117
- `packages/ui/src/flowReportModel.ts` 192

**Inspa Cloud in the editor**

- `apps/desktop/scripts/check-cloud-key.mjs` 114
- `apps/desktop/test/check-cloud-key.test.ts` 97
- `e2e/cloud-bundle-daemon.spec.ts` 191
- `e2e/cloud-sign-in-daemon.spec.ts` 137
- `e2e/editor-cloud-slots.spec.ts` 333
- `packages/cli/src/cloud-auth.test.ts` 237
- `packages/cli/src/cloud-bundle.test.ts` 299
- `packages/cli/src/cloud-bundle.ts` 112
- `packages/cli/src/cloud-sign-in.test.ts` 226
- `packages/cli/src/cloud-sign-in.ts` 122
- `packages/cli/src/cloud-status.test.ts` 48
- `packages/cli/src/routes/cloud.ts` 86
- `packages/editor/src/cloud/SlotHosts.tsx` 157
- `packages/editor/src/cloud/loader.test.ts` 269
- `packages/editor/src/cloud/loader.ts` 234
- `packages/editor/src/cloud/slots.ts` 118
- `packages/editor/src/cloud/useCloud.ts` 57
- `packages/ui/src/api/cloud-bundle.test.ts` 42
- `packages/ui/src/editor2/EditorCloudSlots.test.tsx` 166
- `packages/ui/src/editor2/cloudHost.test.tsx` 184
- `packages/ui/src/editor2/cloudHost.ts` 116

**Live cursors and people**

- `e2e/event-socket-presence.spec.ts` 163
- `e2e/fake-presence-room.ts` 127
- `e2e/kit-follow.spec.ts` 131
- `packages/cli/src/command-check-presence.test.ts` 208
- `packages/cli/src/presence-events.test.ts` 103
- `packages/cli/src/presence-events.ts` 128
- `packages/cli/src/presence-relay.test.ts` 101
- `packages/cli/src/presence-relay.ts` 213
- `packages/cli/src/routes/presence.ts` 31
- `packages/editor/src/PeerCursors.tsx` 110
- `packages/editor/src/PeopleIsland.tsx` 268
- `packages/editor/src/people/PeerLayer.tsx` 154
- `packages/editor/src/people/guests.tsx` 113
- `packages/kit/follow.d.ts` 54
- `packages/kit/follow.js` 171
- `packages/kit/people.css` 140
- `packages/kit/test/follow.test.ts` 193
- `packages/overlay/src/presence.ts` 558
- `packages/overlay/src/protocol/presence.ts` 18
- `packages/overlay/test/overlay-presence.test.ts` 455
- `packages/protocol/src/commands/presence.test.ts` 178
- `packages/protocol/src/commands/presence.ts` 343
- `packages/protocol/src/overlay/presence.ts` 80
- `packages/ui/src/app/usePresence.test.ts` 136
- `packages/ui/src/app/usePresence.tsx` 257
- `packages/ui/src/editor2/EditorFollow.test.tsx` 68

**Stress tests**

- `packages/editor/src/inspector/Stress.tsx` 112
- `packages/overlay/src/stress.test.ts` 239
- `packages/overlay/src/stress.ts` 473

**Checks panel and the design critics behind it**

- `e2e/checks-first-open.spec.ts` 130
- `e2e/editor-checks.spec.ts` 173
- `e2e/editor-frame-one-fix.spec.ts` 152
- `e2e/editor-simple-one-fix.spec.ts` 119
- `packages/core/src/critics/accessibility.test.ts` 99
- `packages/core/src/critics/accessibility.ts` 190
- `packages/core/src/critics/copy.test.ts` 107
- `packages/core/src/critics/copy.ts` 269
- `packages/core/src/critics/design-system.test.ts` 122
- `packages/core/src/critics/design-system.ts` 111
- `packages/core/src/critics/index.ts` 27
- `packages/core/src/critics/jsx-scan.ts` 268
- `packages/core/src/critics/registry.test.ts` 102
- `packages/core/src/critics/registry.ts` 72
- `packages/core/src/designCheck/comment.test.ts` 192
- `packages/core/src/designCheck/comment.ts` 255
- `packages/core/src/edit/check-critics.test.ts` 189
- `packages/core/src/edit/check-critics.ts` 96
- `packages/editor/src/panels/ChecksPanel.tsx` 870
- `packages/editor/src/panels/backgroundChecks.ts` 87
- `packages/editor/src/panels/dismissed.test.ts` 75
- `packages/editor/src/panels/dismissed.ts` 94
- `packages/protocol/src/critic.test.ts` 52
- `packages/protocol/src/critic.ts` 145
- `packages/ui/src/contrastMatrix.test.ts` 113
- `packages/ui/src/contrastMatrix.ts` 226
- `packages/ui/src/designCheckBus.ts` 84
- `packages/ui/src/designCheckModel.test.ts` 114
- `packages/ui/src/designCheckModel.ts` 158
- `packages/ui/src/pageAuditModel.test.ts` 254
- `packages/ui/src/pageAuditModel.ts` 562
- `packages/ui/src/systemHealthModel.test.ts` 205
- `packages/ui/src/systemHealthModel.ts` 475
- `templates/inspa-design-check.yml` 63

**Layers panel**

- `packages/editor/src/layers/LayersPanel.tsx` 687
- `packages/editor/src/layers/layers.css` 65
- `packages/editor/src/layers/rowMenu.test.ts` 27
- `packages/editor/src/layers/rowMenu.ts` 26
- `packages/editor/src/layers/scrollRow.test.ts` 23
- `packages/editor/src/layers/scrollRow.ts` 36

**Leftover explore screens**

- `e2e/editor-explore-actions.spec.ts` 212
- `e2e/editor-explore-frame.spec.ts` 515
- `e2e/explore-badge-filter.spec.ts` 130
- `e2e/explore-bring-back.spec.ts` 249
- `e2e/explore-earlier.spec.ts` 124
- `e2e/explore-gate6.spec.ts` 253
- `e2e/explore-html-section-composer.spec.ts` 104
- `e2e/explore-html-section.spec.ts` 204
- `e2e/explore-pick-handoff.spec.ts` 118
- `e2e/explore-pick-trail.spec.ts` 142
- `e2e/explore-pile.spec.ts` 222
- `e2e/explore-project-seed.spec.ts` 121
- `e2e/explore-replace-screen.spec.ts` 199
- `e2e/explore-state-takes.spec.ts` 168
- `e2e/explore-throw-away.spec.ts` 220
- `e2e/explore-variant-instead.spec.ts` 173
- `packages/cli/src/explored-sheet.test.ts` 125
- `packages/cli/src/explored-sheet.ts` 73
- `packages/core/src/explore-bring-back.test.ts` 175
- `packages/core/src/explore-pick-handoff.test.ts` 258
- `packages/core/src/explore-variant-instead.test.ts` 127
- `packages/core/src/explore-variant-instead.ts` 255
- `packages/editor/src/drafts/EarlierExplorations.test.ts` 42
- `packages/editor/src/drafts/EarlierExplorations.tsx` 92
- `packages/editor/src/drafts/ExplorePickChip.tsx` 60
- `packages/editor/src/drafts/ExplorePileChip.test.ts` 18
- `packages/editor/src/drafts/ExplorePileChip.tsx` 137
- `packages/editor/src/drafts/ExploreProjectCard.tsx` 50
- `packages/editor/src/drafts/exploreSeed.test.ts` 119
- `packages/editor/src/drafts/exploreSeed.ts` 175
- `packages/editor/src/drafts/startExplore.ts` 74
- `packages/editor/src/frames/ExploreBadge.test.ts` 38
- `packages/editor/src/frames/ExploreBadge.tsx` 40
- `packages/ui/src/editor2/hostDrafts.explore.test.ts` 25
- `packages/ui/src/editor2/hostDrafts.exploreActions.test.ts` 185
- `packages/ui/src/editor2/hostDrafts.filter.test.ts` 39
- `packages/ui/src/editor2/hostDrafts.pile.test.ts` 64
- `packages/ui/src/modes/draftFilter.test.ts` 47
- `packages/ui/src/modes/draftFilter.ts` 80
- `packages/ui/src/modes/explore-api.test.ts` 96
- `packages/ui/src/modes/explore-api.ts` 80
- `packages/ui/src/modes/sectionTakes.test.ts` 68
- `packages/ui/src/modes/sectionTakes.ts` 65
- `packages/ui/src/modes/sectionTakesHost.ts` 49

**Client guests and client workspaces ***

- `e2e/client-workspaces-engine.spec.ts` 90
- `packages/agents/src/guest-sandbox.ts` 347
- `packages/cli/src/command-check-guest.test.ts` 201
- `packages/cli/src/guest-run-ref.ts` 109
- `packages/cli/src/guest-runs.test.ts` 572
- `packages/cli/src/guest-runs.ts` 493
- `packages/cli/src/routes/client-workspaces.test.ts` 113
- `packages/cli/src/routes/client-workspaces.ts` 43
- `packages/core/src/client-workspaces.test.ts` 194
- `packages/core/src/client-workspaces.ts` 224
- `packages/core/src/guest-edit.test.ts` 147
- `packages/core/src/guest-edit.ts` 130
- `packages/core/src/guest-host.test.ts` 282
- `packages/core/src/guest-host.ts` 254
- `packages/core/src/guests.test.ts` 472
- `packages/core/src/guests.ts` 351
- `packages/protocol/src/commands/client-workspaces.test.ts` 51
- `packages/protocol/src/commands/client-workspaces.ts` 59
- `packages/protocol/src/commands/guests.test.ts` 106
- `packages/protocol/src/commands/guests.ts` 173
- `packages/ui/src/api/workspaces.test.ts` 72
- `packages/ui/src/api/workspaces.ts` 71
- `packages/ui/src/editor2/EditorHost.client.test.tsx` 221
- `packages/ui/src/editor2/EditorReviewer.test.tsx` 151
- `packages/ui/src/editor2/clientHost.test.ts` 55
- `packages/ui/src/editor2/clientHost.ts` 69

**Share links and hosted snapshots ***

- `e2e/editor-draft-share.spec.ts` 324
- `packages/cli/src/share-packet.ts` 303
- `packages/cli/src/share-snapshot-api.test.ts` 681
- `packages/cli/src/share-snapshot-api.ts` 620
- `packages/cli/src/share-snapshot-data.test.ts` 59
- `packages/cli/src/share-snapshot-data.ts` 53
- `packages/cli/src/share.test.ts` 65
- `packages/cli/src/share.ts` 147
- `packages/core/src/share/packet.test.ts` 191
- `packages/core/src/share/packet.ts` 477
- `packages/editor/src/share/ShareLinks.test.ts` 139
- `packages/editor/src/share/ShareLinks.tsx` 345
- `packages/protocol/src/commands/share.ts` 179
- `packages/ui/src/editor2/shareHost.ts` 83

**Import sheet ***

- `packages/cli/src/import-project-api.ts` 151
- `packages/editor/src/import/ImportSheet.tsx` 432
- `packages/editor/src/import/StartSheets.tsx` 98
- `packages/kit/import.css` 259
- `packages/ui/src/editor2/importHost.ts` 78

**Feedback form and Write a ticket ***

- `.github/ISSUE_TEMPLATE/feedback.yml` 60
- `.github/workflows/triage-from-app.yml` 27
- `e2e/editor-feedback.spec.ts` 155
- `packages/cli/src/command-check-tickets.test.ts` 111
- `packages/cli/src/feedback.test.ts` 172
- `packages/cli/src/feedback.ts` 251
- `packages/cli/src/routes/feedback.test.ts` 162
- `packages/cli/src/routes/feedback.ts` 84
- `packages/cli/src/routes/tickets.test.ts` 174
- `packages/cli/src/routes/tickets.ts` 135
- `packages/cli/src/support-note.test.ts` 164
- `packages/cli/src/support-note.ts` 75
- `packages/core/src/tickets-store.ts` 136
- `packages/core/src/tickets.test.ts` 262
- `packages/core/src/tickets.ts` 225
- `packages/editor/src/feedback/FeedbackSheet.tsx` 173
- `packages/editor/src/feedback/feedback.css` 7
- `packages/editor/src/feedback/feedback.test.ts` 79
- `packages/editor/src/feedback/feedback.ts` 121
- `packages/protocol/src/commands/tickets.test.ts` 84
- `packages/protocol/src/commands/tickets.ts` 146
- `packages/ui/src/api/tickets.ts` 58
- `scripts/triage-from-app.mjs` 85

**Open a PR from Home, data-gap chips, Check in Chrome, per-page theme, dictation, element locks ***

- `e2e/check-in-chrome.spec.ts` 165
- `e2e/data-gaps.spec.ts` 192
- `e2e/launcher-open-pull.spec.ts` 274
- `packages/editor/src/composer/dictation.ts` 65
- `packages/editor/src/frames/ChromeNotice.tsx` 65
- `packages/editor/src/frames/DataEditChip.tsx` 169
- `packages/editor/src/frames/DataGapChip.tsx` 215
- `packages/editor/src/frames/ThemeChip.tsx` 135
- `packages/editor/src/frames/checkInChrome.test.ts` 137
- `packages/editor/src/frames/checkInChrome.ts` 153
- `packages/editor/src/frames/chrome-notice.css` 18
- `packages/editor/src/frames/chromeCheck.test.ts` 104
- `packages/editor/src/frames/chromeCheck.ts` 100
- `packages/editor/src/frames/dataGaps.test.ts` 65
- `packages/editor/src/frames/dataGaps.ts` 99
- `packages/editor/src/frames/dataWrites.test.ts` 32
- `packages/editor/src/frames/dataWrites.ts` 65
- `packages/editor/src/overlay/LockMark.tsx` 36
- `packages/editor/src/overlay/frame-lock.test.ts` 92
- `packages/editor/src/overlay/frame-lock.ts` 100
- `packages/editor/src/overlay/locks.test.ts` 71
- `packages/editor/src/overlay/locks.ts` 48
- `packages/editor/src/overlay/useLockKeys.ts` 41
- `packages/protocol/src/overlay/data-gaps.ts` 39
- `packages/ui/src/EmptyState.test.tsx` 161
- `packages/ui/src/EmptyState.tsx` 67
- `packages/ui/src/FontLibrary.tsx` 183
- `packages/ui/src/MockStateOverlay.ts` 85
- `packages/ui/src/editor2/hostDataGaps.test.ts` 64
- `packages/ui/src/editor2/hostDataGaps.ts` 194
- `packages/ui/src/editor2/hostLocks.test.ts` 58
- `packages/ui/src/editor2/hostLocks.ts` 66
- `packages/ui/src/launcher/screens/open-pull/index.tsx` 474
- `packages/ui/src/launcher/screens/open-pull/open-pull.css` 24
- `packages/ui/src/launcher/screens/open-pull/open-pull.test.tsx` 252

**QUESTION 1: plain HTML and CSS projects**

- `e2e/draft-make-page-html.spec.ts` 177
- `e2e/editor-html-make-real.spec.ts` 184
- `packages/cli/src/command-check-static-handoff.test.ts` 185
- `packages/cli/src/explore-prompt-html.test.ts` 80
- `packages/cli/src/routes/static-handoff.test.ts` 66
- `packages/cli/src/routes/static-handoff.ts` 126
- `packages/cli/src/static/handoff-cli.ts` 143
- `packages/cli/src/static/handoff.test.ts` 308
- `packages/cli/src/static/handoff.ts` 603
- `packages/cli/src/static/project.ts` 87
- `packages/cli/src/static/server.test.ts` 193
- `packages/cli/src/static/server.ts` 215
- `packages/core/src/explore-html-takes.test.ts` 234
- `packages/core/src/html-stamp.test.ts` 32
- `packages/core/src/html-stamp.ts` 118
- `packages/core/src/prototypes-html.test.ts` 149
- `packages/ui/src/api/static-handoff.ts` 42
- `templates/html-css/README.md` 18
- `templates/html-css/components/button.html` 2
- `templates/html-css/components/feature-card.html` 5
- `templates/html-css/components/site-footer.html` 4
- `templates/html-css/components/site-header.html` 10
- `templates/html-css/index.html` 28
- `templates/html-css/pricing.html` 24
- `templates/html-css/scripts/include.js` 27
- `templates/html-css/styles/base.css` 55
- `templates/html-css/styles/components.css` 67
- `templates/html-css/styles/tokens.css` 29

**QUESTION 2: the unattended-agent setup**

- `.claude/agents/architect.md` 14
- `.claude/agents/engineer.md` 10
- `.claude/agents/polish-reviewer.md` 9
- `.claude/agents/qa.md` 11
- `.claude/hooks/guard-paths.sh` 24
- `.claude/skills/audit/SKILL.md` 32
- `.claude/skills/chief-of-staff/SKILL.md` 28
- `.claude/skills/engineer/SKILL.md` 29
- `.claude/skills/orchestrator/SKILL.md` 68
- `.claude/skills/polish-pass/SKILL.md` 17
- `.claude/skills/port-module/SKILL.md` 18
- `.claude/skills/product/SKILL.md` 56
- `.claude/skills/qa/SKILL.md` 25
- `.claude/skills/research/SKILL.md` 15
- `.claude/skills/security-sweep/SKILL.md` 20
- `.claude/skills/status-report/SKILL.md` 22
- `.claude/skills/tech-lead/SKILL.md` 20
- `.github/workflows/branch-cleanup.yml` 94
- `.github/workflows/merge-check.yml` 176
- `.github/workflows/red-ledger.yml` 55
- `docs/CHANGELOG.md` 33
- `docs/company.md` 74
- `docs/ownership.md` 25
- `docs/research/QUEUE.md` 16
- `docs/research/harnesses.md` 229
- `docs/research/mcp-strategy.md` 256
- `docs/research/onboarding.md` 212
- `docs/research/responsive.md` 240
- `docs/research/screen-routing.md` 286
- `docs/research/speed.md` 227
- `docs/research/tokens-round-trip.md` 172
- `docs/research/undo-history.md` 201
- `docs/research/wireframes.md` 360
- `e2e/main-reds.mjs` 178
- `e2e/main-reds.test.mjs` 174
- `scripts/branch-cleanup.mjs` 302
- `scripts/branch-cleanup.test.mjs` 332
- `tools/board.py` 3114
- `tools/ci_metrics.py` 1280
- `tools/flake_ledger.py` 585
- `tools/polish_evidence.py` 135
- `tools/progress_board.py` 850
- `tools/red_ledger.py` 330
- `tools/test_board.py` 4329
- `tools/test_ci_metrics.py` 1112
- `tools/test_flake_ledger.py` 392
- `tools/test_progress_board.py` 477
- `tools/test_red_ledger.py` 289

Kept although their names suggest otherwise: `core/src/explore-drafts.ts` and `cli/src/explore-drafts-api.ts` (prototypes are built on them), `core/src/guardrails` (asks before a behaviour change; contrast for "Readable"), `packages/data` (Empty, Loading and Error states), `cli/src/cloud-auth.ts` only for `configDir`, which moves out before the rest goes, and `layers/tree.ts`, `overlayLink.ts` and `matchingCount.ts` (selection uses them).

## Order

1. Fixes, two subagents: canvas (1, 2, 6) and editing, send, attach (3, 4, 5, 7).
2. Delete, one area per commit, in the table's order. After each: build, typecheck, tests, `look.mjs`.
3. Shell.
4. Designs as worktrees and saved chats, then the first four screen groups, then the other three.
5. Fresh-eyes check, repeated until a full pass finds nothing.
