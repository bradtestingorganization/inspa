// Types for e2e/cpu-throttle.mjs (#1738), so playwright.config.ts type-checks.
export function throttleRate(env?: Record<string, string | undefined>): number | null;
export function addCpuThrottle(playwright: unknown, rate: number, options?: { log?: string }): object;
export function installCpuThrottle(env?: Record<string, string | undefined>): object | null;
