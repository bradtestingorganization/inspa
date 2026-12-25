/** The words of a Word document (.docx), one paragraph per line: call transcripts often come as one, and not every agent can open it. */
import { inflateRawSync } from "node:zlib";
import { decodeEntities } from "./link-fetch.js";

/** Most text a document may unpack to. */
const MAX_XML = 32 * 1024 * 1024;
const ENTRY = 0x02014b50;
const END = 0x06054b50;

/** One file out of a zip, or undefined when it has none by that name. */
function unzipOne(zip: Buffer, name: string): Buffer | undefined {
  // The end record is the last thing in the file but for a comment of up to 64 KB.
  let end = zip.length - 22;
  while (end >= 0 && end > zip.length - 22 - 0xffff && zip.readUInt32LE(end) !== END) end--;
  if (end < 0 || zip.readUInt32LE(end) !== END) return undefined;
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0 && zip.readUInt32LE(at) === ENTRY; n--) {
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 46, nameEnd) === name) {
      const local = zip.readUInt32LE(at + 42);
      const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(from, from + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_XML });
    }
    at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return undefined;
}

/** The document's text; undefined when it can't be read as one. */
export function docxText(file: Uint8Array): string | undefined {
  try {
    const xml = unzipOne(Buffer.from(file), "word/document.xml")?.toString("utf8");
    if (!xml) return undefined;
    const text = decodeEntities(
      xml
        .replace(/<w:tab\/>/g, "\t")
        .replace(/<w:br\b[^>]*>|<\/w:p>/g, "\n")
        .replace(/<[^>]*>/g, ""),
    );
    return text.replace(/\n{3,}/g, "\n\n").trim() || undefined;
  } catch {
    return undefined;
  }
}
