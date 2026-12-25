/**
 * What to do with a request while Inspa stands in for the backend: `data` (the app's own backend: watch it, or answer
 * it here), `drop` (a tracker or a log: never offer because of it, and never send it while sample data is on) or `pass`
 * (the app's own files, fonts, the dev server's own calls).
 *
 * It also runs in the page, as source text: it can use nothing from outside itself.
 */
export function dataCall(method: string, url: URL, pageOrigin: string | null, accept: string, known: readonly string[]): "data" | "drop" | "pass" {
  if (!/^https?:$/.test(url.protocol)) return "pass";
  const p = url.pathname;
  // Inspa's own stand-in for a service, wherever it is.
  if (p.startsWith("/__inspa/")) return "pass";
  const same = url.origin === pageOrigin;
  const get = method === "GET" || method === "HEAD";
  if (/^\/(?:__|@|node_modules\/|_next\/|_astro\/|_nuxt\/|\.vite|sockjs-node|src\/)/.test(p) && (same || !pageOrigin)) return "pass";
  if (/(?:^|\.)(?:fonts\.(?:googleapis|gstatic)\.com|registry\.npmjs\.org|jsdelivr\.net|unpkg\.com|esm\.sh|cdnjs\.cloudflare\.com)$/.test(url.hostname))
    return "pass";
  if (
    /(?:^|[.-])(?:google-analytics|analytics|googletagmanager|doubleclick|segment|sentry|posthog|mixpanel|amplitude|plausible|hotjar|clarity|fullstory|datadoghq|datadog|newrelic|nr-data|bugsnag|logrocket|intercom|umami|matomo|statsig|launchdarkly|telemetry|vitals|facebook|hs-analytics|rudderstack|heapanalytics)[.-]/i.test(
      `${url.hostname}.`,
    ) ||
    /\/(?:analytics|telemetry|collect|beacon|track|tracking|pageview|page-view|vitals|web-vitals|rum|metrics\/client|log|logs\/client|heartbeat|_vercel|cdn-cgi)(?:\/|$)/i.test(
      p,
    )
  )
    return "drop";
  if (/\.(?:m?jsx?|tsx?|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|wasm|mp[34]|webm|ogg|pdf|txt|xml|webmanifest|glb|gltf|pbf|mvt)$/i.test(p))
    return "pass";
  if (!get) return "data";
  const api = /(?:^|\/)(?:api|rest|graphql|gql|trpc|v\d+)(?:\/|$)/i.test(p) || /^api[.-]/i.test(url.hostname);
  const segments = p.split("/").filter(Boolean);
  const isKnown = known.some((k) => {
    const want = k.split("/").filter(Boolean);
    const tail = segments.slice(-want.length);
    return want.length > 0 && tail.length === want.length && want.every((w, i) => w.startsWith("[") || w === tail[i]);
  });
  if (same) {
    // A router's own page data, or a piece of a page: the app's own server makes those.
    if (/\.data$/.test(p) || /[?&](?:_data|_rsc|_routes)\b/.test(url.search) || /text\/(?:html|x-component)/.test(accept)) return "pass";
    if (/\.json$/i.test(p) && !api) return "pass";
    return api || isKnown || /\bjson\b/i.test(accept) ? "data" : "pass";
  }
  return "data";
}
