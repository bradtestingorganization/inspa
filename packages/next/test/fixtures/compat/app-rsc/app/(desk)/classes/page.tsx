import Image from "next/image";
import { createElement, Fragment as Group } from "react";
import { Callout } from "../../../components/Callout";
import { KeyedList } from "../../../components/KeyedList";
import { Wrappers } from "../../../components/Wrappers";

const Heading = "h2";
const UI = { Box: "div" } as const;
const RELEASE_NOTES = '<p class="from-html">Rendered from <em>a string</em>.</p>';

// One element of every kind the stamping treats differently (the Next.js docs page, "What gets a source").
// The page is a Server Component; KeyedList and Wrappers are Client Components.
export default function ClassesPage() {
  return (
    <main className="page">
      <h1>Stamping classes</h1>
      <Group>
        <p className="in-fragment">Inside a fragment imported under another name.</p>
      </Group>
      <Heading className="dynamic-tag">A tag chosen at run time</Heading>
      <UI.Box className="member-tag">A tag read from an object</UI.Box>
      <Callout className="forwarded">Props handed on to the element</Callout>
      <Image src="/mark.svg" alt="Harbor Supply mark" width={48} height={48} unoptimized />
      <svg className="inline-svg" viewBox="0 0 10 10" width="24" height="24" role="img" aria-label="Dot">
        <circle cx="5" cy="5" r="4" />
      </svg>
      {createElement("p", { className: "created" }, "Made with createElement, not JSX.")}
      <div className="html-host" dangerouslySetInnerHTML={{ __html: RELEASE_NOTES }} />
      <KeyedList bare rows={[{ term: "Open", detail: "Not packed yet" }, { term: "Packed", detail: "Waiting for a sailing" }]} />
      <KeyedList rows={[{ term: "Shipped", detail: "On its way" }]} />
      <Wrappers />
    </main>
  );
}
