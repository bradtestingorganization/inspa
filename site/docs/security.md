---
title: Privacy and security
description: What inspa can touch, and what leaves your computer.
---
## What leaves your computer

| What | When | Where it goes |
| --- | --- | --- |
| Your message, and the parts of your code and pictures of pages the AI reads, with the [context](chat.html#context) you saved | You ask in the chat, or make a change that needs the AI | The AI you set up |
| What the AI sends to an [MCP server](mcp-servers.html), which can include parts of your project | You added that server, and the AI uses it | That server |
| The address of a Figma frame, with your Figma token | You bring in a Figma design | Figma |
| A build of the pages you pick, with sample data. Data recorded from a real API is never in it | You press **Share** and make a link | inspa Cloud |
| A piece of [context](chat.html#context) | You choose **Keep in Inspa Cloud** on it | Your own account on inspa Cloud |
| A branch, and pictures of before and after | You create a pull request | Your own repository on GitHub |

While a design with an open pull request is open, inspa asks GitHub for the comments on it, with your own GitHub sign-in. When you press **Ask to fix**, that comment goes to the AI too.

inspa also fetches things when you ask for them: a project you clone, a package you install, a sign-in.

That's all. inspa sends no analytics and no crash reports, and it doesn't check for updates. You only need an account to share links or keep context on inspa Cloud, and those are by invitation for now.

Your app itself does what it always does. If it calls your servers, it still calls them on the canvas.

## On your computer

- inspa's server answers to your own computer only. Nobody else on your network can reach it.
- It checks where each request comes from, so a website you have open can't use it.
- [Context](chat.html#context) you save, like a call transcript, is kept with the project on this computer, and git leaves it out. It goes to inspa Cloud only when you choose that, one piece at a time.
- Keys you paste are kept in your own settings folder, outside your projects, in a file only your user can read.

## What the AI can do

In the chat it can read and edit files in your project and look at your pages. It has no terminal and no web access, and requests for files outside the project are refused. The only way out is an [MCP server](mcp-servers.html) you add yourself. A server that runs on your computer is a program with your own rights, so inspa's limits don't hold for it.

Your code, or a comment on a pull request, can still contain text that tries to mislead an AI, so read its changes before you merge them.

An agent you [connect yourself](mcp.html) follows its own settings, not these.

## What inspa never does

- merge a pull request
- push to your main branch
- put passwords, keys or installed packages in the code you export

## For a security review

[SECURITY.md](https://github.com/bradtestingorganization/inspa/blob/main/SECURITY.md) has the details, and points at the code behind each claim.

To report a security problem, please don't put the details in a public issue. Open an [issue](https://github.com/bradtestingorganization/inspa/issues) titled "security contact request" with nothing else in it, and we'll arrange a private way to talk.
