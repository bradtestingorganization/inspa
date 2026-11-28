"use client";
// 20 marked elements. Hosts carry data-mark; component usages carry mark="…".
// The spike compares each mechanism's file:line:column with stampJsx's for the same opening tag.
import { memo } from "react";
import { Card, Row, Wrapper } from "./Parts";

const items = ["a", "b", "c"];

function Icon({ mark }) {
  return <i data-cmark={mark}>*</i>;
}

const MemoBadge = memo(function Badge({ mark, children }) {
  return (
    <span data-cmark={mark}>
      {children}
    </span>
  );
});

export default function Marked({ show = true, extra = {} }) {
  return (
    <main data-mark="m01" id="marked">
      <h1 data-mark="m02">Spike</h1>
      <p
        className="lead"
        data-mark="m03"
      >
        multi-line opening tag
      </p>
      <div><span data-mark="m04">nested on one line</span><em data-mark="m05">second on the line</em></div>
      {"é漢😀"}<b data-mark="m06">after multi-byte text</b>
      <ul>
        {items.map((it) => (
          <li key={it} data-mark="m07">{it}</li>
        ))}
      </ul>
      {show ? <strong data-mark="m08">conditional</strong> : null}
      {show && (
        <>
          <small data-mark="m09">in a fragment</small>
        </>
      )}
      <button {...extra} data-mark="m10" type="button">spread props</button>
			<code data-mark="m11">tab-indented</code>
      <Wrapper label={<u data-mark="m12">passed as a prop</u>} />
      <Icon mark="m13" />
      <MemoBadge mark="m14">memo</MemoBadge>
      <Card mark="m15" title="imported">
        <a data-mark="m16" href="#x">child created here, rendered in Card</a>
      </Card>
      {items.map((it) => (
        <Row key={it} mark="m17" text={it} />
      ))}
      <Card
        mark="m18"
        title="multi-line usage"
      />
      <Wrapper label="x"><Icon mark="m19" /></Wrapper> <Icon mark="m20" />
    </main>
  );
}
