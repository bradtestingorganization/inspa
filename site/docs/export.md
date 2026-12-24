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

Your project has to be on GitHub (see below), and inspa uses GitHub's own tool: install [gh](https://cli.github.com) and sign in with `gh auth login`. The branch it compares with is under **Settings**, **Pull requests go into**.

## Put your project on GitHub

A project that is only on your computer has **Put this project on GitHub** in the Export menu. Pick a name and who can see it: it is private unless you say otherwise. For an organization, put its name in front, like `acme/shop`.

If a file looks like it holds a password or a key, inspa stops and shows you which one before anything is sent.

In a project you started in inspa, everything you made so far goes along. From then on each change starts a design, and you send it as a pull request.

## Answer review comments

Once a design has a pull request, **Chat** shows what reviewers wrote on it, each comment with its file and line. **Ask to fix** has your AI make the change where the comment is, and the same pull request gets the fix. If the design has other changes the pull request doesn't have yet, or the comment is from someone outside the project's team, the fix waits until you press **Send to pull request**.

inspa only reads the comments. It doesn't reply to them or resolve them: that is done on GitHub.

## Put it in your app

This writes a design's changes into your app's own files. They aren't committed, and you can undo it.

If you changed the same lines yourself in the meantime, inspa says so and lets you choose.

> New designs start from your last commit. Commit what you put in, or a new design starts without it.

## The rest

- **A picture** of a page, at normal or double size.
- **The changes as a patch file**, for a project that isn't on GitHub.
- **The code** as a zip or in a folder.

Passwords, keys and installed packages are never in the code you export.
