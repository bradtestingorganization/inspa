// The app as its owner wrote it: no Inspa plugin. The compat harness runs it as it is in
// zero-config mode and swaps in plugin/next.config.mjs for plugin mode (compat.json).
/** @type {import("next").NextConfig} */
const nextConfig = {
  reactStrictMode: true,
};

export default nextConfig;
