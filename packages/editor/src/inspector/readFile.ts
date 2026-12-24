/** A file as the daemon takes one: base64, with no `data:` in front. */
export function readBase64(file: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onerror = () => fail(new Error("That file couldn't be read."));
    r.onload = () => ok(String(r.result).replace(/^[^,]*,/, ""));
    r.readAsDataURL(file);
  });
}
