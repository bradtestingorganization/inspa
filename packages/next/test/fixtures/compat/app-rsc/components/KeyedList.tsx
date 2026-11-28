"use client";

import { Fragment as Row } from "react";

interface Entry {
  term: string;
  detail: string;
}

// A Client Component that uses React's Fragment under two other names: the keyed rows (imported as
// `Row`), and a wrapper that is a <section> or nothing at all. React takes only `key` and `children`
// on a Fragment, so nothing else may be added to either.
export function KeyedList({ rows, bare = false }: { rows: Entry[]; bare?: boolean }) {
  const Wrapper = bare ? Row : "section";
  return (
    <Wrapper>
      <dl className="keyed">
        {rows.map((row) => (
          <Row key={row.term}>
            <dt>{row.term}</dt>
            <dd>{row.detail}</dd>
          </Row>
        ))}
      </dl>
    </Wrapper>
  );
}
