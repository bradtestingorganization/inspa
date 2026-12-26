---
title: Troubleshooting
description: What to try when something doesn't work.
---
Start with `inspa doctor` in your app's folder. It checks the usual causes and says how to fix them.

## My app doesn't start

Read the last lines it printed, because they usually name what is missing. Most often its packages aren't installed, or it needs settings from a `.env` file.

If inspa picks the wrong command, change **Start command** in Settings. Or start your app yourself and pass its address:

```sh
inspa canvas --url http://localhost:3000
```

## A page is empty or shows an error

The page is your real app, so it needs what the app needs: a server that is running, or someone signed in. Press **Fill with sample data** on the page, and inspa fills it with made-up records and signs in a made-up person. Or sign in on the page itself. What inspa can stand in for is in [Supported apps](supported-apps.html#apps-that-need-a-backend).

## I can't pick something on the page

- Choose **Edit** first. With **Move**, a click picks the whole page.
- In a Next.js app, parts drawn by a Server Component need the [build plugin](supported-apps.html#the-build-plugin).
- React 19.0 doesn't say where things are written. Update to 19.1 or add the plugin.

## My change says it's waiting

Some changes can't be written straight to the code, so they go to your AI. If none is set up, they wait. Open **Settings**, then **LLM connectors and GitHub**. [Which changes, and why](edit-by-hand.html#where-the-change-goes).

## The chat doesn't answer

Open **Settings**, then **LLM connectors and GitHub**, to see if your AI is signed in. If you use a key, check that it still works and has credit at that company.

## I can't create a pull request

- The project has to be on GitHub.
- `gh` has to be installed and signed in: `gh auth login`.

Until then, **Export** has the changes as a patch file.

## The port is busy

inspa takes the next free one and prints the address. To choose one yourself, use `--port 4500`.

## `inspa init` couldn't change my settings

It prints the lines to add by hand instead. That happens when a build file is written in a way it can't edit safely.

## Something else

[Report it on GitHub](https://github.com/bradtestingorganization/inspa/issues). Say what you did, what you expected and what happened, and add what `inspa doctor` prints. Read it before you post it, because it includes names of folders on your computer.
