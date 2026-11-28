import withInspa from "@inspa/next";

// Plugin mode only: the compat harness copies this over next.config.mjs and puts @inspa/next in node_modules.
/** @type {import("next").NextConfig} */
const nextConfig = {};

export default withInspa(nextConfig);
