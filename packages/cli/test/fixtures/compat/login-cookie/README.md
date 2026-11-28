# Fixture: an app behind a cookie login (#1449)

`server.mjs` is a small server-rendered app with a sign-in form, in plain Node with no dependencies.
It stands in for a customer's app whose pages need a session, so the local proxy's two sign-in rules (`packages/cli/src/proxy/session.ts`) can be tested against something real.

- `packages/cli/src/proxy/session.test.ts` signs in through a real proxy over HTTP and reads the exact headers.
- `e2e/proxy-login.spec.ts` signs in inside the canvas frame of a real `inspa`, in a browser.

## Run it

```sh
cd product
node packages/cli/test/fixtures/compat/login-cookie/server.mjs
```

It prints its address and a sign-in secret it made up for this run; nothing in this folder holds one.
In another terminal, from a folder that is a git repository, open it in Inspa through the proxy:

```sh
npx inspa --url http://localhost:<port>
```

Switch the canvas to Interact, sign in, and reload: the canvas is still signed in.
The top of `server.mjs` lists its routes and options (a `Domain` on the cookie, `SameSite`, `Secure`, absolute redirects, a redirect to an identity provider).

## What the proxy covers, and what it does not

Covered, and checked by the two tests above:

- A form sign-in inside the canvas with a session cookie the app sets for its host (`HttpOnly`, `SameSite=Lax`, `Strict`, or `None` with `Secure`):
  the cookie passes through as sent and the next canvas load is signed in.
- A cookie with `Domain=` the dev server's hostname: at the frame's address the browser would refuse it, so that one attribute is removed.
- Redirects to the dev server's own absolute address are pointed at the proxy;
  a redirect to another address (an identity provider) is left alone.

Not covered:

- A sign-in through an identity provider on another site when the app keeps its `state` in a `SameSite=Lax` cookie:
  the browser does not send that cookie on the provider's return inside a frame.
  A provider on `127.0.0.1` on another port works.
- An identity provider that only allows a fixed callback URL: it returns to the dev server's own address, outside the proxy.
- Tokens kept in `localStorage` or `sessionStorage`: that storage is per address, port included.
- A sign-in the browser already holds for `http://localhost:<port>`: the canvas frame is at `127.0.0.1`, which is another site to a browser.
  Sign in once inside the canvas.
  (Making the Inspa page and the frame use the dev server's hostname is a follow-up ticket.)
- An app that only accepts requests from a configured origin: in the canvas the `Origin` is the proxy's address.

The CLI reference docs page, "Signing in to your app in the canvas", says the same for users.
