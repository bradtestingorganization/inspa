/**
 * The type a `@inspa/protocol` zod schema parses to, as `z.infer` gives it, without `@inspa/ui` depending on zod
 * (#1493): the UI takes protocol shapes type-only, so its bundle needs no schema to name one.
 */
export type Infer<S extends { _zod: { output: unknown } }> = S["_zod"]["output"];
