---
title: Install and update
description: Run inspa from its source, in your browser or as a desktop app.
---
> There are no installers to download yet. When there are, this page will have them.

## In your browser

You need Git and Node 22.

```sh
git clone https://github.com/bradtestingorganization/inspa.git
cd inspa
npm ci
npm run build
```

Then start it from any folder:

```sh
node /path/to/inspa/packages/cli/bin/inspa.js
```

It opens at `http://127.0.0.1:4400`, or the next free port. If you started it in an app's folder, that app comes first in the list. Stop it with [[Ctrl]] [[C]].

These docs write that command as `inspa`. To have it that short yourself, add an alias to your shell's settings:

```sh
alias inspa="node /path/to/inspa/packages/cli/bin/inspa.js"
```

## As a desktop app

The desktop app is a window around the same editor. After the steps above you also need [Rust](https://rustup.rs) and Tauri's command line tool:

```sh
cargo install tauri-cli --version 2.12.4 --locked
cd apps/desktop/src-tauri
cargo run
```

## Update

```sh
git pull
npm ci
npm run build
```

## Remove

Delete the `inspa` folder. In your projects, inspa keeps its designs and history in a folder called `.inspa`. Export or put in anything you want to keep before you delete that one.

## Check your setup

From your app's folder, `inspa doctor` looks at Node, the start command, Git, GitHub and your AI, and says how to fix what's missing. It only reads files.
