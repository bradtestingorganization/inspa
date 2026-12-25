---
title: MCP servers
description: Let the chat reach another app, like your notes, your issues or your content.
---
![Adding Linear: the list of servers on the left, what it is and a button to add it on the right](app-mcp-servers)

An MCP server gives an AI the tools of another app. Add one, and you can ask for things like "use the text from our launch page in Notion" or "fix what this Linear issue says".

This is about what the chat in inspa can reach. To let an agent outside inspa work on your canvas, see [connect your own agent](mcp.html).

## Add one

1. Press the logo, then **Skills and MCP servers**.
2. Choose **Add an MCP server**.
3. Pick one, or search. The search covers the official MCP registry.
   Servers marked **Official** are run by the company itself. For the others you see who made them, because many are copies made by someone else.
4. Press **Add server**. If the app wants you to sign in, a button opens its page in your browser.

You can also paste what a server's own page gives you: its address, the command that starts it, or its settings (the part with `mcpServers`). If it needs a key, there is a box for it.

inspa connects to a server once before it keeps it, so you know that it works.

### Good ones to start with

- **Mobbin** and **Refero** show the AI screens from real apps and websites. Both need a paid plan.
- **Storybook** tells it which components your team has and how to use them. Your Storybook has to be running, with its add-on `@storybook/addon-mcp`.
- **PostHog** tells it how people use your pages.
- **zeroheight** and **Supernova** hold your design system's written rules.

## What the chat may do with it

- **Only read** is how each one starts. The chat gets only the tools that say they change nothing.
- **Everything it can** also lets the chat change and delete things in that app, without asking you first.

Some servers don't say which of their tools only read. inspa knows which ones do in Storybook. For any other, the chat can't use those until you choose **Everything it can**.

## Before you add one

- A server on the web gets what the chat sends it, which can include parts of your project. Add it only if you trust who runs it.
- A server that runs on your computer is a program someone else made, with the same rights as you have. inspa shows you the command first.

Your keys and sign-ins stay on this computer, in inspa's own settings folder and never in your project. Servers work in all your projects. **Open**, then **Remove**, forgets one together with its key.

## Good to know

- Claude Code and Codex in the chat can use them, and so can the services that run through Claude Code. Cursor can't.
- inspa doesn't use the MCP servers a project sets up by itself, because opening someone's project should not start their programs.
- GitHub's server needs a key of your own, because it doesn't let new apps sign in.

> We tried adding servers by address, by command and from the registry, and used them with a real AI. We haven't tried signing in to each app in the list. [Tell us](https://github.com/bradtestingorganization/inspa/issues) if one misbehaves.
