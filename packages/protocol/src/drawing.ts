/**
 * A drawing the agent makes from the one in the message ("make this sketch wider"): what is different from a copy of
 * it. The editor puts it beside the original; no code changes.
 */
import { z } from "zod";

/** The heading the drawings in a message go under, after the person's words. */
export const DRAWN_HEAD = "Drawn on the canvas, selected:";

const Color = z.string().max(64);
const looks = {
  name: z.string().max(200),
  text: z.string().max(4000),
  /** The words' color, or a sticky note's. */
  color: Color,
  fill: Color,
  stroke: Color,
  strokeWidth: z.number().min(0).max(200),
  fontSize: z.number().min(4).max(400),
  radius: z.number().min(0).max(1000),
  opacity: z.number().min(0).max(1),
  bold: z.boolean(),
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  /** A line's ends or a pencil's path, in the same coordinates as x and y. */
  points: z.array(z.tuple([z.number(), z.number()])).max(2000),
  /** A component's own values. */
  props: z.record(z.string(), z.unknown()),
};

export const DrawnChangeSchema = z
  .object({ id: z.string().min(1), ...looks })
  .partial()
  .required({ id: true });
export type DrawnChange = z.infer<typeof DrawnChangeSchema>;

export const DrawnAdditionSchema = z
  .object({
    ...looks,
    /** Its own name in this answer, so something else can go in it. */
    id: z.string().min(1),
    /** The layer it goes in; left out, straight on the canvas. */
    in: z.string().min(1),
    /** What an arrow or line sticks to. */
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .partial()
  .extend({ kind: z.enum(["frame", "rect", "ellipse", "line", "arrow", "pencil", "text", "note"]) });
export type DrawnAddition = z.infer<typeof DrawnAdditionSchema>;

export const DrawingAnswerSchema = z.object({
  /** What is different, in a few words. */
  headline: z.string().max(300).optional(),
  change: z.array(DrawnChangeSchema).max(500).default([]),
  remove: z.array(z.string()).max(500).default([]),
  add: z.array(DrawnAdditionSchema).max(500).default([]),
});
export type DrawingAnswer = z.infer<typeof DrawingAnswerSchema>;
