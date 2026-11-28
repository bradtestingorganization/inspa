// Types for e2e/perf-stats.mjs (#794, #1601), so the perf specs type-check.
export function p95(values: number[]): number;
export function median(values: number[]): number;
export function allowedMs(budget: number, slack?: number, tolerance?: number): number;
export function roundsVerdict(values: number[], limit: number, rounds: number): "ok" | "over" | "again";
/** A reading of the machine, taken outside the product. */
export interface Reading {
  /** 1-minute load average over the number of cores. */
  loadPerCore: number;
  /** The fixed CPU benchmark in a Node worker, ms (median of its runs). */
  benchMs: number;
}
export interface FitnessLimits {
  maxLoadPerCore: number;
  maxBenchRatio: number;
  reference: { benchMs: number };
}
export interface Fitness {
  fit: boolean;
  why: string[];
}
export function fitness(reading: Reading, limits: FitnessLimits): Fitness;
export function finalVerdict(verdict: "ok" | "over", readings: Fitness[]): "ok" | "over" | "unmeasured";
export const NOT_MEASURED: string;
