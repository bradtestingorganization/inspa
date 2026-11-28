import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ImageAssetList, type ImageSourceInfo, type ReplaceImageRequest } from "./api.js";
import { replaceImageCommand } from "./commands.js";
import { ReplaceImage, resolveImport } from "./ReplaceImage.js";

afterEach(cleanup);

const TARGET = { src: "src/Header.tsx:4:7", tag: "img" };
const SOURCE: ImageSourceInfo = { kind: "import", value: "./assets/logo.svg", binding: "logoUrl", shared: false, tag: "img", alt: "Acme" };
const LIST: ImageAssetList = {
  folder: "src/assets",
  kind: "bundled",
  truncated: false,
  assets: [
    { path: "public/hero.webp", name: "hero.webp", bytes: 10 },
    { path: "src/assets/icons/star.png", name: "star.png", bytes: 10 },
    { path: "src/assets/logo.svg", name: "logo.svg", bytes: 10 },
  ],
};

function setup(source: Promise<ImageSourceInfo> = Promise.resolve(SOURCE)) {
  const imageSource = vi.fn(() => source);
  const listImages = vi.fn(() => Promise.resolve(LIST));
  const replaceImage = vi.fn((req: ReplaceImageRequest) =>
    Promise.resolve({ file: "src/Header.tsx", src: req.target, files: ["src/Header.tsx"], message: "Replaced image logo.svg → star.png", step: 3, asset: req.asset ?? "src/assets/new.svg", added: !req.asset }),
  );
  const onApplied = vi.fn();
  render(
    <ReplaceImage
      target={TARGET}
      imageSource={imageSource}
      listImages={listImages}
      imageUrl={(p) => `/api/replace-image/file?path=${encodeURIComponent(p)}`}
      replaceImage={replaceImage}
      route={() => ({ route: "/" })}
      onApplied={onApplied}
      onClose={() => {}}
    />,
  );
  return { imageSource, replaceImage, onApplied };
}

describe("ReplaceImage (#410)", () => {
  it("shows the current src, lists repo images as thumbnails (current disabled), filters by name, and replaces in one request", async () => {
    const { imageSource, replaceImage, onApplied } = setup();
    expect(imageSource).toHaveBeenCalledWith(TARGET.src);
    await waitFor(() => expect(screen.getByTestId("replace-image-current").textContent).toBe("<img> shows ./assets/logo.svg"));
    const choices = screen.getAllByTestId("replace-image-choice");
    expect(choices.map((c) => c.textContent)).toEqual(["hero.webp", "star.png", "current"]);
    expect((choices[2] as HTMLButtonElement).disabled).toBe(true);
    expect(choices[1]!.querySelector("img")!.getAttribute("src")).toBe("/api/replace-image/file?path=src%2Fassets%2Ficons%2Fstar.png");

    fireEvent.change(screen.getByLabelText("Filter images by name"), { target: { value: "STAR" } });
    expect(screen.getAllByTestId("replace-image-choice").map((c) => c.textContent)).toEqual(["star.png"]);
    fireEvent.change(screen.getByLabelText("Filter images by name"), { target: { value: "nothing" } });
    expect(screen.getByText("No images match “nothing”.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter images by name"), { target: { value: "star" } });

    fireEvent.click(screen.getByTestId("replace-image-choice"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(replaceImage).toHaveBeenCalledWith({ target: TARGET.src, asset: "src/assets/icons/star.png", route: "/" });
    expect(onApplied.mock.calls[0]![0]).toMatchObject({ step: 3, message: "Replaced image logo.svg → star.png" });
  });

  it("uploads a file through Asset drop's checks", async () => {
    const { replaceImage } = setup();
    await waitFor(() => expect(screen.getAllByTestId("replace-image-choice").length).toBe(3));
    const input = screen.getByTestId("replace-image-file") as HTMLInputElement;
    const huge = new File([new Uint8Array(3 * 1024 * 1024)], "huge.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [huge] } });
    await waitFor(() => expect(screen.getByTestId("replace-image-error").textContent).toMatch(/at most 2 MB/));
    expect(replaceImage).not.toHaveBeenCalled();

    const svg = new File([`<svg xmlns="http://www.w3.org/2000/svg"/>`], "New Logo.svg", { type: "image/svg+xml" });
    fireEvent.change(input, { target: { files: [svg] } });
    await waitFor(() => expect(replaceImage).toHaveBeenCalledTimes(1));
    const req = replaceImage.mock.calls[0]![0];
    expect(req.upload).toMatchObject({ name: "New Logo.svg", mediaType: "image/svg+xml" });
    expect(atob(req.upload!.data)).toBe(`<svg xmlns="http://www.w3.org/2000/svg"/>`);
  });

  it("explains a computed src and offers nothing to apply", async () => {
    const { replaceImage } = setup(Promise.reject(new ApiError("This image's src is computed (`src`), so Inspa can't tell which file to change.", 422, "computed")));
    await waitFor(() => expect(screen.getByTestId("replace-image-refused").textContent).toMatch(/computed/));
    await waitFor(() => expect(screen.getAllByTestId("replace-image-choice").length).toBe(3));
    for (const c of screen.getAllByTestId("replace-image-choice")) expect((c as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("replace-image-upload") as HTMLButtonElement).disabled).toBe(true);
    expect(replaceImage).not.toHaveBeenCalled();
  });

  it("shows a server refusal and stays open", async () => {
    const { replaceImage, onApplied } = setup();
    replaceImage.mockImplementationOnce(() => Promise.reject(new ApiError("The SVG contains a <script>", 422, "invalid")));
    await waitFor(() => expect(screen.getAllByTestId("replace-image-choice").length).toBe(3));
    fireEvent.click(screen.getAllByTestId("replace-image-choice")[0]!);
    await waitFor(() => expect(screen.getByTestId("replace-image-error").textContent).toBe("Couldn't replace the image: The SVG contains a <script>"));
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("resolves import paths and has a palette command", () => {
    expect(resolveImport("src/components/Header.tsx", "../assets/logo.svg?url")).toBe("src/assets/logo.svg");
    expect(replaceImageCommand({ enabled: false, open: () => {} })).toMatchObject({ id: "replace-image", title: "Replace image", disabled: true });
  });
});
