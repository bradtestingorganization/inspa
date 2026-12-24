---
title: Connect your own agent
description: Let Claude Code, Cursor or Codex see your canvas and work on it.
---
inspa is also an MCP server. Your agent can then see what you picked, read your comments, look at the pages and record what it did in your history.

## Connect it

The short way is in inspa: **Settings**, **Agents and GitHub**, then **Add** under **Your own agent**.

Or from your app's folder:

```sh
inspa init --agent claude
```

Use `cursor` or `codex` for those. It shows what it will change and asks first.

For any other agent, the server is `inspa mcp`. In Claude Code by hand that is:

```sh
claude mcp add inspa -- inspa mcp
```

If `inspa` isn't a command on your computer yet, write `node /path/to/inspa/packages/cli/bin/inspa.js` in its place. An alias isn't enough here.

## Try it

With your app open in inspa, pick something and ask your agent:

- "Make what I picked in inspa a bit calmer."
- "Do what my comments in inspa say."
- "Check this page at phone size in inspa."

When your agent isn't sure what you want, it can ask. The question shows at the top of the chat in inspa, and your answer goes back to the agent.

## The tools it gets

| Tool | What it does |
| --- | --- |
| `get_selection` | What you picked, and where it is in the code |
| `get_canvas` | The app's pages |
| `get_comments`, `reply_comment` | Read, answer and resolve comments |
| `screenshot` | A picture of a page or one thing on it |
| `get_page_errors` | What broke on a page after a change |
| `resolve_element`, `find_usages` | Where something is written, and where it's used |
| `list_tokens`, `list_components`, `get_component` | Your colors, spacing and components |
| `get_styles`, `edit_styles` | Read and change how something looks |
| `check` | New colors and sizes that bypass your own |
| `compare_with_main` | Pictures of before and after |
| `make_options`, `pick_option` | Make versions, and keep one |
| `ask_designer` | Ask you a question in inspa |
| `get_session`, `record_step` | Read your history and add to it |
| `handoff` | Open a draft pull request |

Your agent keeps its own permissions. The limits on the [chat inside inspa](agents.html#what-it-can-and-can-t-do) don't apply to it.
