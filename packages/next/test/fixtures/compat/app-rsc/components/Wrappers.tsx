"use client";

import Link from "next/link";
import { Fragment, type ElementType, type ReactNode } from "react";

// Names that are React's Fragment in one place and something else in another (#1432, QA of PR #1723):
// only the Fragment may go without a usage stamp; the link and the list keep theirs.
// The module also has a name of its own that the loader's helper would otherwise take (QA's second pass).
const __inspaU = "kept by the app";
function Bare() {
  const Wrap = Fragment;
  return (
    <Wrap>
      <span className="bare-text">No wrapper at all</span>
    </Wrap>
  );
}

function Linked() {
  const Wrap = Link;
  return (
    <Wrap href="/orders/1043" className="wrapped-link">
      Order 1043
    </Wrap>
  );
}

// A list that is a Fragment unless told otherwise. It hands its other props on only to a real element: a
// Fragment takes nothing but `key` and `children`.
function List({ as: Tag = Fragment, children, ...rest }: { as?: ElementType; children: ReactNode; href?: string; className?: string }) {
  return <Tag {...(Tag === Fragment ? {} : rest)}>{children}</Tag>;
}

// The same list written without that care: it hands all its props on, whatever its tag (#1733). Used with no props
// it hands on nothing a Fragment does not take, so the app logs no error; with the plugin its own usage stamp is
// among its props, and it must not reach the Fragment. As a link, the <a> keeps it.
function Spread({ as: Tag = Fragment, children, ...rest }: { as?: ElementType; children: ReactNode; href?: string; className?: string }) {
  return <Tag {...rest}>{children}</Tag>;
}

export function Wrappers() {
  return (
    <div className="wrappers" data-own={__inspaU}>
      <Bare />
      <Linked />
      <List>
        <span className="list-default">A list with no wrapper</span>
      </List>
      <List as={Link} href="/orders/1044" className="list-as-link">
        A list as a link
      </List>
      <Spread>
        <span className="spread-default">A spreading list with no wrapper</span>
      </Spread>
      <Spread as={Link} href="/orders/1045" className="spread-as-link">
        A spreading list as a link
      </Spread>
    </div>
  );
}
