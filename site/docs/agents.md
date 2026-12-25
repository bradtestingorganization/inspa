---
title: Set up your AI
description: Use the plan you already have, or a key of your own. Editing by hand needs neither.
---
![The setup screen: the chat in inspa on the left, your own agent on the right](app-agents)

Open **Settings**, then **Agents and GitHub**.

## A plan you already have

| | You need |
| --- | --- |
| **Claude Code** | [Claude Code](https://claude.com/claude-code), and a Claude plan |
| **Codex** | OpenAI's Codex, and a ChatGPT plan |

Sign in from that screen. inspa uses the sign-in on your computer and adds nothing to your bill.

## A key of your own

Choose **Use another AI** and paste a key.

| Service | What you get |
| --- | --- |
| **OpenCode** | GLM, Kimi, Qwen, DeepSeek and more with one key |
| **OpenRouter** | Models from many companies with one key |
| **Z.ai** | GLM |
| **Kimi** | Kimi |
| **DeepSeek** | DeepSeek |
| **Claude API** | Claude, paid by use |

The key is kept on your computer, outside your project. These run through Claude Code's program, pointed at the service you chose, so the limits below stay the same.

> OpenCode is the one we have tested with a real key. The others are built the same way but haven't been tried end to end. [Tell us](https://github.com/bradtestingorganization/inspa/issues) if one misbehaves.

## Pick a model, and how much it thinks

The message box names the model that runs. Click its name to pick another one.

The bars beside it are how much the model thinks before it answers, from Low to Max. More thinking takes longer and uses more of your plan. Each model shows only the steps it has, and one without any shows no bars.

## What it can and can't do

The AI in the chat can read and edit files inside your project, and look at the pages on your canvas. It can't run commands, browse the web or touch files outside the project. It reaches other apps only through the [MCP servers](mcp-servers.html) you add. How freely it edits is [your choice](chat.html#what-it-may-do).

## Use the agent you already have open

If you work in Claude Code, Cursor or Codex, it can see and change the same canvas. See [connect your own agent](mcp.html).
