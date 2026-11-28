import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

// JSX that never becomes HTML: Next draws it into a PNG.
export default function Icon() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#1c2530", color: "#fff", fontSize: 20 }}>H</div>,
    size,
  );
}
