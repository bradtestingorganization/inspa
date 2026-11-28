import { memo } from "react";

export const Badge = memo(function Badge({ status }: { status: "active" | "paused" }) {
  return <span className={`badge badge-${status}`}>{status === "active" ? "Active" : "Paused"}</span>;
});
