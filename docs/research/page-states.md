# Which states a page has

2026-12-24. Question from the founder: normal, loading and error are not true of every app. Some pages have none of them, some have more. What should the state menu list?

## What apps do

- **There is no fixed set.** The usual design list is Scott Hurff's UI stack: ideal, empty, error, partial, loading ([scotthurff.com](https://www.scotthurff.com/posts/why-your-user-interface-is-awkward-youre-ignoring-the-ui-stack/)). They come from a page that asks for data. A page that asks for nothing has only its normal look.
- **Next.js** gives each route optional files: `loading`, `error`, `not-found`, `forbidden`, `unauthorized` ([file conventions](https://nextjs.org/docs/app/api-reference/file-conventions)). `loading.js` is a Suspense fallback for the page below the layout, so a layout that waits for data isn't covered by it.
- **TanStack Router** has a pending, an error and a not-found component per route or for the whole router. The pending one shows only after 1 s and then for at least 500 ms ([data loading](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading)), so a fast page has a loading state people never see.
- **Most client-side apps** decide in the component: a request that hangs is loading, one that fails is the error, an empty list is the empty state. Storybook with MSW makes the states the same way, by holding or failing the request.
- **Failures differ.** A page often treats 404 and 403 apart from a server error.

## What Inspa does

1. A state is listed only when the page can be in it. A page seen to ask for no data lists its normal look only, and the menu says why.
2. For a page that asks for data, the daemon opens it with its requests held, failed, or answered 404 or 403 (the last two only when its code handles them) and compares the picture and the words with the normal look.
   - It looks different: the state is listed.
   - It looks the same, or it is blank: the state is under **Not designed yet**, and "Design it" asks the agent for it.
3. With sample data on, "A little data", "Lots of data" and "Empty" are made the same way.
4. States an app declares itself always win, so an app with more has more.

## What this can't see

- Data that a server component or a loader fetches. The page doesn't ask for it in the browser, so its requests can't be held. Inspa claims nothing there: it neither lists those states nor calls them missing. Showing `loading.js` and `error.js` for such a route needs a hook in the Next.js plugin.
- An app that uses Inspa's own Vite plugin has no request report, so it is judged by the pictures alone.
