"use client";
// The cost page: `rows` rows of 5 host elements each (one call site per element kind).
export default function Big({ rows }) {
  const out = [];
  for (let i = 0; i < rows; i++) {
    out.push(
      <div key={i} className="row" data-big="row">
        <span data-big="a">{i}</span>
        <span data-big="b">name {i}</span>
        <a data-big="c" href={"#" + i}>link</a>
        <button data-big="d" type="button">go</button>
      </div>,
    );
  }
  return <div id="big">{out}</div>;
}
