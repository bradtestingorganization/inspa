// Types for @inspa/kit/wireframe (wireframe.js): the wireframe kit's components and manifest (#569, FR-18), and its
// spacing scale (#648).
import type { CSSProperties, FunctionComponent, HTMLAttributes, ReactElement, ReactNode } from "react";

/** A component's size: a number is a width in px; width and height may be px numbers or CSS lengths. */
export type WireframeSize = number | string | { width?: number | string; height?: number | string };

/** What every wireframe component takes: a size and an optional label; the rest goes to its root element. */
export interface WireframeProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  size?: WireframeSize;
  label?: string;
  className?: string;
  style?: CSSProperties;
}

export declare function WireframeRoot(props: WireframeProps & { dark?: boolean; children?: ReactNode }): ReactElement;
export declare function WFBox(props: WireframeProps & { children?: ReactNode }): ReactElement;
export declare function WFText(props: WireframeProps & { lines?: number; heading?: boolean }): ReactElement;
export declare function WFButton(props: WireframeProps & { variant?: "primary" | "secondary" }): ReactElement;
export declare function WFInput(props: WireframeProps & { kind?: "text" | "select"; placeholder?: string }): ReactElement;
export declare function WFCheckbox(props: WireframeProps & { checked?: boolean }): ReactElement;
export declare function WFNav(props: WireframeProps & { side?: boolean; items?: number; current?: number }): ReactElement;
export declare function WFTabs(props: WireframeProps & { items?: number; current?: number }): ReactElement;
export declare function WFTable(props: WireframeProps & { rows?: number; columns?: number }): ReactElement;
export declare function WFImage(props: WireframeProps & { ratio?: string | number }): ReactElement;
export declare function WFCard(props: WireframeProps & { children?: ReactNode }): ReactElement;
export declare function WFAvatar(props: WireframeProps): ReactElement;

/** One manifest entry, for the Library panel (PN-5) and the agent's draft prompt. */
export interface WireframeComponent {
  /** The kit part, as the ticket names it (WF-Box …). */
  id: string;
  /** The export name to import from @inspa/kit/wireframe. */
  name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: FunctionComponent<any>;
  description: string;
  /** A JSX snippet for a draft. */
  example: string;
  /** Default size in px; a null height follows the content. */
  size: { width: number; height: number | null };
}

export declare const WIREFRAME_COMPONENTS: readonly WireframeComponent[];

/** One step of the kit's spacing scale: a custom property wireframe.css declares, and its value. */
export interface WireframeSpaceToken {
  /** `--wf-space-1` … `--wf-space-8`. */
  readonly name: string;
  /** A px length, e.g. `"16px"`. */
  readonly value: string;
}

/** The kit's spacing scale, 4 px grid (DS-Foundations › Space): 4, 8, 12, 16, 24, 32, 48, 64 px, smallest first. */
export declare const WIREFRAME_SPACING: readonly WireframeSpaceToken[];
