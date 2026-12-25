---
title: Supported apps
description: What opens in inspa, what has been tested, and the limits we know of.
---
## Frameworks

inspa looks at your project's files to find out what it is and how to start it.

| Your app | Works |
| --- | --- |
| Vite with React 18, or 19.1 and later | Yes |
| React Router 7, Remix 2 | Yes |
| Next.js, Pages Router with webpack | Yes |
| Next.js, App Router | Yes, with [one limit](#next-js) |
| Astro with React parts | Yes |
| Create React App, webpack with React | Yes |
| A folder with HTML and CSS | Yes |
| React 19.0 | Only with the [build plugin](#the-build-plugin). React 19.1 fixes it |

In a repository with several apps, start inspa in the app's folder, or anywhere in the repository to choose one.

## Apps that need a backend

You can open an app whose keys, database or backend aren't on your computer. For what is missing, inspa puts something in its place while the app runs:

| Missing | What the app gets |
| --- | --- |
| Settings and keys from a `.env` file | Made-up values of the right kind. Your own values are always used first |
| Postgres, MySQL or SQLite | A small database of its own, with your app's tables |
| MongoDB, Firebase or Appwrite | A small copy of it on your computer, with the kinds of records your code describes |
| Clerk, Supabase, Redis on Upstash, Plaid | Answers made on your computer |
| Any other backend | Answers made from the types in your code. For plain JavaScript, your AI reads the code to learn what the answers look like |

When a page has nothing to show, or asks for a sign-in, press **Fill with sample data** on it. inspa fills the pages with made-up records and signs in a made-up person. All of it is kept in the project's `.inspa` folder, which git ignores.

A made-up key can't reach a real service, so a payment or an email doesn't happen. Firebase's Realtime Database and Atlas Search have nothing in their place yet. Postgres and MongoDB need a package that is downloaded from npm the first time an app uses them.

## Styles

Changes by hand are written the way your code already does it:

- Tailwind classes
- CSS files and CSS Modules
- inline styles

Styles that are worked out in code, such as `active ? "bold" : "normal"`, can't be rewritten safely by a tool. Those changes go to [your AI](agents.html) instead.

## Next.js

In the App Router, parts drawn by a Server Component can't be picked until you add the [build plugin](#the-build-plugin). Client Components can be picked and changed as they are.

With Turbopack, the canvas doesn't show Next's own build errors yet. The Pages Router on Turbopack hasn't been tested: use webpack for now.

## The build plugin

Most apps need nothing added. If inspa can't tell where something on the page comes from, add its plugin:

```sh
inspa init
```

It shows the change to your build settings first and asks before it makes it. `inspa init --remove` takes it out.

## Apps it is tested with

Every night inspa is checked against these open-source apps, each at a fixed version:

| App | Built with |
| --- | --- |
| [Epic Stack](https://github.com/epicweb-dev/epic-stack) | React Router 7 |
| [Base Stack](https://github.com/forge42dev/base-stack) | React Router 7 |
| [shadcn-admin](https://github.com/satnaing/shadcn-admin) | Vite |
| [Bulletproof React](https://github.com/alan2207/bulletproof-react) | Vite |
| [Excalidraw](https://github.com/excalidraw/excalidraw) (starting it only) | Vite |
| [TanStack Start basic](https://github.com/TanStack/router) | TanStack Start |
| [Next.js App Router playground](https://github.com/vercel/next-app-router-playground) | Next.js App Router |
| [SaaS starter](https://github.com/nextjs/saas-starter) (Postgres, Stripe and a sign-in, none of them there) | Next.js App Router |
| [Tailwind Next.js blog](https://github.com/timlrx/tailwind-nextjs-starter-blog) | Next.js App Router |
| [React Hook Form docs](https://github.com/react-hook-form/documentation) | Next.js Pages Router |
| [Astro with React](https://github.com/withastro/astro) | Astro |
| [PatternFly seed](https://github.com/patternfly/patternfly-react-seed) | webpack |
| [Tailwind landing page](https://github.com/tailwindtoolbox/Landing-Page) | HTML and CSS |

## What doesn't work yet

Vue, Svelte and Angular apps, native mobile apps, and sites you don't have the code for.
