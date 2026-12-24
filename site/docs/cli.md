---
title: Commands
description: What inspa can do from the terminal.
---
`inspa` here stands for `node /path/to/inspa/packages/cli/bin/inspa.js`, unless you [gave it a short name](install.html#in-your-browser). Add `--help` to any command for all it takes.

| Command | What it does |
| --- | --- |
| `inspa` | Opens Home, with your projects. The app whose folder you're in comes first |
| `inspa canvas` | Opens this folder's canvas right away, without Home |
| `inspa doctor` | Checks your computer and this project, and says how to fix what's missing |
| `inspa init` | Adds the [build plugin](supported-apps.html#the-build-plugin). With `--agent`, connects [your own agent](mcp.html) |
| `inspa mcp` | The server your own agent talks to |
| `inspa check` | Finds new colors and sizes in your changes that bypass your own |
| `inspa open <pull request>` | Gets a GitHub pull request's branch and opens it, once you confirm |
| `inspa where` | How the command is reached on this computer |

For a folder of HTML and CSS there are two more: `inspa export --zip` writes the site as a zip, and `inspa handoff "<title>"` makes a package for engineers.

## Options for opening an app

These go with `inspa canvas`, and most with `inspa` too.

| Option | What it does |
| --- | --- |
| `--url <address>` | Use an app that's already running. Nothing is detected or started |
| `--app <name>` | Which app to open, in a repository with several |
| `-p`, `--port <port>` | The port for inspa. 4400 if you don't say, or the next free one |
| `--no-open` | Print the address and don't open the browser |
| `--no-proxy` | Open your app directly. For apps that have the build plugin |
| `--keep-headers` | Leave your app's security headers exactly as they are |

## Checks for a script

`inspa doctor --json` prints the checks as JSON. `inspa check --format json` does the same for the design check, and `--fail-on error` sets when it counts as failed.
