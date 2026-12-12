export function Button(props: { variant: string; onClick?: () => void; children?: unknown }) {
  return <button {...props} className={`btn btn-${props.variant}`} />;
}
