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
- **A call, a brief or a page you like:** [save it as context](#context).

Type `/` to use one of your [skills](skills.html).

What you picked shows above your message. Take it off with the cross.

## From Figma

In Figma, right-click a frame and choose **Copy link to selection**. Paste the link in the message box, say where it goes, and send. Sent without words, inspa builds it.

The first time, inspa asks for a Figma access token. Generate one in Figma's settings, under **Security**, with only `file_content:read` turned on.

The AI gets the frame's layers, words, colors, sizes, pictures and icons, and builds it with your own components. inspa reads the frame once: later changes in Figma don't come along, and inspa never changes anything in Figma.

- **One frame at a time.** A very large frame loses its innermost layers, and inspa tells the AI so.
- **Fonts stay yours.** The design's font is used only if your app already has it.
- **Figma limits how often you can read a file.** With a View or Collab seat that is a few times a month. You can always paste a picture of the frame instead.

## Context

Context is what the AI should know while it builds: call transcripts, briefs, notes, reference pictures, videos, links. Add it in either place:

- **On Home**, press **Context** on a project.
- **In a design**, open **Context** in the left panel, or press ⌘5.

Add files, add a link, or write a note. A PDF or a transcript dropped on the message box is saved there too.

In a design, choose who it is for:

- **For this design** keeps it with the open design. It goes when you delete the design.
- **For the whole project** gives it to every design.

You can move it later. The AI sees the names of what you saved, reads what bears on your message, and says in its answer what it used. To point it at one, type @ and pick it, or choose **Mention in chat** from its menu.

An earlier chat can be context as well: in the list of chats, open its menu and choose **Save as context**. A picture you sent has the same button.

- **25 MB a file** is the most, and 200 MB for a video or a recording.
- **A video is seen as pictures** of its moments. The AI doesn't hear it.
- **Recordings aren't heard.** Save the call's transcript.
- **A link is read once**, when you save it. Save it again to read it again. A page behind a sign-in can't be read, so take a picture of it.
- inspa won't save text that holds a password or key.

### Keep it in Inspa Cloud

Context stays on your computer, out of your code, your pull requests and your shared links. To have a piece on your other computers too, open its menu and choose **Keep in Inspa Cloud**. Only that piece is copied, to your own account, and only you can see it. This works for the whole project's context, not for one design's.

Inspa Cloud takes up to 25 MB a file, and 100 MB and 200 files a project. Take a piece out from the same menu, or on the **Context** page of your account.

## In my app, in the background, or a prototype

![The menu with three choices, In my app, In the background and Prototype](app-where)

**In my app** changes your pages, and goes in the pull request. **In the background** does too, but an agent works on its own copy and adds the change when it is done, so you can keep designing. **Prototype** tries the idea on top of your app and stays out of the pull request until you add it. See [prototypes](prototypes.html).

## What it may do

![The menu that picks which AI runs and what it may do](app-agent)

- **Ask before edits** shows each change first.
- **Visual only** changes looks and layout, never logic.
- **Auto** edits without asking.

In every mode the AI can read and edit files in your project and look at your pages. It can't run commands on your computer or browse the web. To let it reach another app, like Notion, add an [MCP server](mcp-servers.html).

To keep the AI away from one thing, pick it and press [[L]].

## While it works

The logo's spiral moves while the AI does. Stop it with [[⌘.]].

Several agents can work at once. Send a message **In the background**, or start another chat and send one there. The agents in your other chats are listed at the top of the chat, with what each is doing. Click one to open its chat, or stop it there. Up to three work in the background; the next one waits its turn.

If you changed the same thing meanwhile, the agent makes its change again on top of yours.

## Afterwards

The answer says what changed and on which pages. **Undo** takes the whole answer back, however many files it touched. Or just say what to do differently.
