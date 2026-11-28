import { describe, expect, it } from "vitest";
import { extractComponents } from "./components.js";

const slotsOf = (src: string) => Object.fromEntries(extractComponents(src)[0]!.props.map((p) => [p.name, p.slot ?? null]));

describe("extractComponents: slot props", () => {
  it("marks ReactNode, ReactElement, JSX.Element, children and *Slot props as node slots", () => {
    expect(
      slotsOf(`
        import type { ReactNode, ReactElement } from "react";
        interface CardProps {
          title: string;
          header?: ReactNode;
          icon?: React.ReactElement<IconProps>;
          media: JSX.Element | null;
          aside?: ReactElement;
          badge?: React.JSX.Element;
          children?: React.ReactNode;
          actionSlot?: unknown;
          count?: number;
        }
        export function Card({ title }: CardProps) { return <div>{title}</div>; }
      `),
    ).toEqual({ title: null, header: "node", icon: "node", media: "node", aside: "node", badge: "node", children: "node", actionSlot: "node", count: null });
  });

  it("follows local aliases and unions, and marks functions returning JSX as render slots", () => {
    expect(
      slotsOf(`
        type Content = ReactNode;
        type Renderer<T> = (item: T) => ReactNode;
        export const List = <T,>({ items }: {
          items: T[];
          empty?: Content | string;
          renderItem: (item: T, i: number) => JSX.Element;
          renderFooter?(): ReactNode;
          onSelect?: (item: T) => void;
          children?: (state: { open: boolean }) => ReactNode;
          label?: string | ReactNode;
        }) => <ul />;
      `),
    ).toEqual({ items: null, empty: "node", renderItem: "render", renderFooter: "render", onSelect: null, children: "render", label: "node" });
  });

  it("keeps the other prop fields as they were", () => {
    const [c] = extractComponents(`
      interface PanelProps {
        /** Top. */
        title?: ReactNode;
      }
      export function Panel({ title = "Panel" }: PanelProps) { return <section />; }
    `);
    expect(c!.props).toEqual([{ name: "title", type: "ReactNode", optional: true, default: "Panel", description: "Top.", slot: "node" }]);
  });
});
