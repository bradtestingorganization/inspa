# next-app-client

A compat fixture (#1431): Next.js 15.5.29 on the App Router with `next dev` (webpack), React 19.3.1 in `package.json`.
The page `app/page.tsx` is a Server Component; the board it renders (`components/`) is `"use client"` components.
Nothing of Inspa is in the app: `plugin` mode copies the two files in `plugin/` over `next.config.mjs` and `app/layout.tsx`.

```sh
cd product && npm run build
node scripts/compat/run.mjs next-app-client --mode plugin
node scripts/compat/run.mjs next-app-client --mode zero-config
```

Measured on the CI Mac (8 GB M1) at commit `4fc7aebc`:

- Install size: 391 MB of `node_modules` (`npm ci`, 2.5 seconds from a warm npm cache).
- Cold start, with no `.next` folder: `next dev` prints "Ready" after 1.1 to 1.2 seconds, and its first compile of `/` takes 2.0 seconds (2.4 with `withInspa`).
  From starting `inspa` to the first selectable element in `plugin` mode: 5.4 seconds, and 6.7 on a busier machine.

The results and what fails today are in the [Testing and CI](https://inspa.app/docs/testing.html) docs page, "The fixtures".
