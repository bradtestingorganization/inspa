---
title: Export and pull requests
description: Get your work out, in the form the next person needs.
---
![The Export menu: a pull request, a picture, a patch file, a zip or a folder](app-export)

**Export** is at the top right.

## Create a pull request

![A pull request is created from a design, with pictures of the page before and after](film:pr)

inspa puts your changes on a branch, pushes it and opens a **draft** pull request, with pictures of each page before and after. Keep editing if you like: new changes can go to the same pull request.

inspa never merges it.

Your project has to be on GitHub, and inspa uses GitHub's own tool: install [gh](https://cli.github.com) and sign in with `gh auth login`. The branch it compares with is under **Settings**, **Pull requests go into**.

## Put it in your app

This writes a design's changes into your app's own files. They aren't committed, and you can undo it.

If you changed the same lines yourself in the meantime, inspa says so and lets you choose.

> New designs start from your last commit. Commit what you put in, or a new design starts without it.

## The rest

- **A picture** of a page, at normal or double size.
- **The changes as a patch file**, for a project that isn't on GitHub.
- **The code** as a zip or in a folder.

Passwords, keys and installed packages are never in the code you export.
