/**
 * A video as one picture of its moments: agents read pictures, not films. The moments are spread over its length and go
 * left to right, then down.
 */
const WAIT_MS = 15_000;
/** The picture stays under what agents take without making it smaller. */
const WIDE = { columns: 3, rows: 3, width: 640 };
const TALL = { columns: 5, rows: 2, width: 360 };

function heard(v: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), WAIT_MS);
    const end = (then: () => void) => () => {
      clearTimeout(timer);
      then();
    };
    v.addEventListener(event, end(resolve), { once: true });
    v.addEventListener(
      "error",
      end(() => reject(new Error("unreadable"))),
      { once: true },
    );
  });
}

async function seek(v: HTMLVideoElement, to: number): Promise<void> {
  const there = heard(v, "seeked");
  v.currentTime = to;
  await there;
}

/** A JPEG in base64, or null for a video this computer can't show. */
export async function videoStills(file: Blob): Promise<string | null> {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  const url = URL.createObjectURL(file);
  try {
    const ready = heard(v, "loadeddata");
    v.src = url;
    await ready;
    // A recording made in a browser doesn't say how long it is until it was played to its end.
    if (!Number.isFinite(v.duration)) await seek(v, 1e7);
    const length = Number.isFinite(v.duration) ? v.duration : v.currentTime;
    const { columns, rows, width } = v.videoHeight > v.videoWidth ? TALL : WIDE;
    const w = Math.min(width, v.videoWidth);
    const h = Math.round((w * v.videoHeight) / v.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = columns * w;
    canvas.height = rows * h;
    const ctx = canvas.getContext("2d");
    if (!ctx || !w || !h) return null;
    for (let i = 0; i < columns * rows; i++) {
      await seek(v, ((i + 0.5) / (columns * rows)) * length);
      ctx.drawImage(v, (i % columns) * w, Math.floor(i / columns) * h, w, h);
    }
    return canvas.toDataURL("image/jpeg", 0.8).split(",")[1] || null;
  } catch {
    return null;
  } finally {
    v.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}
