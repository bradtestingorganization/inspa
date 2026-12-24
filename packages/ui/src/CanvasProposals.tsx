/** The hidden page take `letter` of screen draft `slug` renders at: A the plain route, any other `?take=<letter>` (cli `prototypeTakeRoute`). */
export function takeRoute(slug: string, letter: string): string {
  return letter === "A" ? `/__inspa/proto/${slug}` : `/__inspa/proto/${slug}?take=${encodeURIComponent(letter)}`;
}
