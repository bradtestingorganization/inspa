---
title: Ask in the chat
description: Say what you want, and your own AI changes the real code.
---
![The chat is asked to show the flowers next to each order, and the Orders page changes](film:ask)

Write in the message box on the left, or press [[⌘K]] from anywhere, and send with [[↵]]. You need [an AI set up](agents.html).

## Say what it is about

- **One thing:** choose **Edit**, click it, then write.
- **A page:** click the page. Hold Shift to pick several.
- **A picture:** paste it, or add it with the paper clip.
- **A Figma design:** [paste its link](#from-figma).
- **Something you can't name:** [draw a circle around it](draw-and-comment.html).

What you picked shows above your message. Take it off with the cross.

## From Figma

In Figma, right-click a frame and choose **Copy link to selection**. Paste the link in the message box, say where it goes, and send. Sent without words, inspa builds it.

The first time, inspa asks for a Figma access token. Generate one in Figma's settings, under **Security**, with only `file_content:read` turned on.

The AI gets the frame's layers, words, colors, sizes, pictures and icons, and builds it with your own components. inspa reads the frame once: later changes in Figma don't come along, and inspa never changes anything in Figma.

- **One frame at a time.** A very large frame loses its innermost layers, and inspa tells the AI so.
- **Fonts stay yours.** The design's font is used only if your app already has it.
- **Figma limits how often you can read a file.** With a View or Collab seat that is a few times a month. You can always paste a picture of the frame instead.

## In my app, or a prototype

![The menu with two choices, In my app and Prototype](app-where)

**In my app** changes your pages, and goes in the pull request. **Prototype** tries the idea on top of your app and stays out of the pull request until you add it. See [prototypes](prototypes.html).

## What it may do

![The menu that picks which AI runs and what it may do](app-agent)

- **Ask before edits** shows each change first.
- **Visual only** changes looks and layout, never logic.
- **Auto** edits without asking.

In every mode the AI can read and edit files in your project and look at your pages. It can't run commands on your computer or browse the web.

To keep the AI away from one thing, pick it and press [[L]].

## While it works

You can keep working. The logo's spiral moves while the AI does. Stop it with [[⌘.]].

## Afterwards

The answer says what changed and on which pages. **Undo** takes the whole answer back, however many files it touched. Or just say what to do differently.
