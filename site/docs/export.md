---
title: Export and pull requests
description: Get your work out, in the form the next person needs.
---
![The Export menu: a pull request, images, a patch file, a zip file or a folder](app-export)

**Export** is at the top right.

Choose **Pull request**, **Image** or another form in the menu.

## Pull request

![A pull request is created from a design, with pictures of the page before and after](film:pr)

inspa puts your changes on a branch, pushes it and opens a **draft** pull request, with pictures of each page before and after. Keep editing if you like: new changes can go to the same pull request.

inspa never merges it.

Your project has to be on GitHub (see below), and inspa uses GitHub's own tool: install [gh](https://cli.github.com) and sign in with `gh auth login`. The branch it compares with is under **Settings**, **Pull requests go into**.

## GitHub repository

A project that is only on your computer has **GitHub repository** in the Export menu. Pick a name and who can see it: it is private unless you say otherwise. For an organization, put its name in front, like `acme/shop`.

If a file looks like it holds a password or a key, inspa stops and shows you which one before anything is sent.

In a project you started in inspa, everything you made so far goes along. From then on each change starts a design, and you send it as a pull request.

## Answer review comments

Once a design has a pull request, **Chat** shows what reviewers wrote on it, each comment with its file and line. **Ask to fix** has your AI make the change where the comment is, and the same pull request gets the fix. If the design has other changes the pull request doesn't have yet, or the comment is from someone outside the project's team, the fix waits until you press **Send to pull request**.

inspa only reads the comments. It doesn't reply to them or resolve them: that is done on GitHub.

## Your app

**Your app** writes a design's changes into your app's own files. They aren't committed, and you can undo it.

If you changed the same lines yourself in the meantime, inspa says so and lets you choose.

> New designs start from your last commit. Commit what you put in, or a new design starts without it.

## Image

Pick the pages, the resolution (1x, 2x or 3x) and the image type (PNG, JPG or WebP). One page is saved as one image. Several come as a zip file, or in the desktop app as a folder in Downloads. With something selected on a page, you can export just that.

You can also open this from a page's own menu: **Export as image**.

## The rest

- **Patch file**: only your changes, for a project that isn't on GitHub.
- **Zip file** and **Folder**: all the code.

Passwords, keys and installed packages are never in the code you export.
