import withInspa from "@inspa/next";

// Plugin mode only: the compat harness copies this over next.config.mjs and links @inspa/next.
/** @type {import("next").NextConfig} */
const nextConfig = {};

export default withInspa(nextConfig);
