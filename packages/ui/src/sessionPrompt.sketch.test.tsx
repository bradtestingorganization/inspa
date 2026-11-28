import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { prototypesApi } from "./api/prototypes.js";
import { sketchRequest, useSessionPrompt } from "./sessionPrompt.js";
import type { SketchAttachment } from "./sketchImage.js";

/** Build from a sketch (change list H3): the new-screen request carries the sketch's picture and its numbered blocks. */
const sketch: SketchAttachment = {
  image: { mediaType: "image/png", src: "data:image/png;base64,AAAA", data: "AAAA", name: "invoices.png" },
  blocks: [{ n: 1, label: "header", x: 3, y: 5, w: 92, h: 13 }],
};

describe("sketchRequest", () => {
  it("is the picture's bytes and the blocks; nothing without bytes", () => {
    expect(sketchRequest(sketch)).toEqual({ mediaType: "image/png", data: "AAAA", name: "invoices.png", blocks: sketch.blocks });
    expect(sketchRequest(undefined)).toBeUndefined();
    expect(sketchRequest({ ...sketch, image: { mediaType: "image/png", src: "/x.png" } })).toBeUndefined();
  });
});

describe("useSessionPrompt: buildScreen with a sketch", () => {
  it("sends the sketch with the new screen, and the running bar shows its picture", async () => {
    let finish!: (v: { slug: string; file: string; route: string }) => void;
    const newPrototype = vi.fn(() => new Promise<{ slug: string; file: string; route: string }>((ok) => (finish = ok)));
    const onNewScreen = vi.fn();
    const api = { newPrototype } as unknown as InspaApi;
    const { result } = renderHook(() => useSessionPrompt({ api, appUrl: "http://localhost:5173/", screens: [], onNewScreen, onChanged: () => undefined }));
    act(() => result.current.buildScreen("Invoices: a new screen", "Invoices", sketch));
    expect(newPrototype).toHaveBeenCalledWith({ prompt: "Invoices: a new screen", name: "Invoices", sketch: { mediaType: "image/png", data: "AAAA", name: "invoices.png", blocks: sketch.blocks } });
    expect(result.current.bar).toMatchObject({ state: "running", thumb: sketch.image.src, text: expect.stringMatching(/from your sketch/) });
    await act(async () => finish({ slug: "invoices", file: ".inspa/prototypes/invoices.tsx", route: "/__inspa/proto/invoices" }));
    await waitFor(() => expect(onNewScreen).toHaveBeenCalledWith("/__inspa/proto/invoices"));
    expect(result.current.bar.state).toBe("landed");
  });

  it("a Build without a sketch sends no sketch and shows no picture", () => {
    const newPrototype = vi.fn(() => new Promise(() => undefined));
    const api = { newPrototype } as unknown as InspaApi;
    const { result } = renderHook(() => useSessionPrompt({ api, appUrl: null, screens: [], onNewScreen: () => undefined, onChanged: () => undefined }));
    act(() => result.current.buildScreen("Settings"));
    expect(newPrototype).toHaveBeenCalledWith({ prompt: "Settings" });
    expect(result.current.bar).not.toHaveProperty("thumb");
  });
});

describe("prototypesApi.newPrototype", () => {
  it("POSTs the sketch in the JSON body", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, prototype: { slug: "a", file: "f", route: "/r" } }), { status: 200 }));
    const api = prototypesApi({ base: "http://x", fetchImpl: fetchImpl as unknown as typeof fetch, call: vi.fn() } as never);
    await api.newPrototype!({ prompt: "p", sketch: { mediaType: "image/png", data: "AAAA", blocks: [] } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://x/api/prototypes");
    expect(JSON.parse(init.body as string)).toEqual({ prompt: "p", sketch: { mediaType: "image/png", data: "AAAA", blocks: [] } });
  });
});
