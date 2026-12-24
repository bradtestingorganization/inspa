export default function Flower({ petals, petal, eye, shape, size = 160 }) {
  const wide = shape === "wide";
  return (
    <svg viewBox="-100 -100 200 200" width={size} height={size} aria-hidden="true">
      {Array.from({ length: petals }, (_, i) => (
        <g key={i} transform={`rotate(${(360 / petals) * i})`}>
          <path
            d={wide ? "M0 0C-46 -24 -44 -92 0 -90C44 -92 46 -24 0 0Z" : "M0 0C-19 -30 -21 -90 0 -92C21 -90 19 -30 0 0Z"}
            fill={petal}
            stroke="rgba(20,20,20,.13)"
            strokeWidth="1.5"
          />
        </g>
      ))}
      <circle r={wide ? 20 : 25} fill={eye} />
      <circle r={wide ? 9 : 12} fill="rgba(255,255,255,.22)" />
    </svg>
  );
}
