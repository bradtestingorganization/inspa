/**
 * Firestore as an app's own server asks it (its library in Node, `firebase-admin`): the same questions as a page's, but
 * as protobuf messages over gRPC. Read and written here as the JSON the web's way has, so one place answers both.
 */
import { randomBytes } from "node:crypto";
import { createServer, type ServerHttp2Stream } from "node:http2";
import type { Store } from "./firebase.js";

type Json = Record<string, unknown>;
/** `[field name, its number, its type]`; `*` before a type is a list, `%` a map by text. */
type Shape = Array<[string, number, string]>;
const ENUMS: Record<string, Record<number, string>> = {
  Null: { 0: "NULL_VALUE" },
  Direction: { 1: "ASCENDING", 2: "DESCENDING" },
  Both: { 1: "AND", 2: "OR" },
  Op: {
    1: "LESS_THAN",
    2: "LESS_THAN_OR_EQUAL",
    3: "GREATER_THAN",
    4: "GREATER_THAN_OR_EQUAL",
    5: "EQUAL",
    6: "NOT_EQUAL",
    7: "ARRAY_CONTAINS",
    8: "IN",
    9: "ARRAY_CONTAINS_ANY",
    10: "NOT_IN",
  },
  Unary: { 2: "IS_NAN", 3: "IS_NULL", 4: "IS_NOT_NAN", 5: "IS_NOT_NULL" },
  Server: { 1: "REQUEST_TIME" },
  Change: { 0: "NO_CHANGE", 1: "ADD", 2: "REMOVE", 3: "CURRENT", 4: "RESET" },
};
export const SHAPES: Record<string, Shape> = {
  Document: [
    ["name", 1, "string"],
    ["fields", 2, "%Value"],
    ["createTime", 3, "time"],
    ["updateTime", 4, "time"],
  ],
  Value: [
    ["nullValue", 11, "Null"],
    ["booleanValue", 1, "bool"],
    ["integerValue", 2, "int64"],
    ["doubleValue", 3, "double"],
    ["timestampValue", 10, "time"],
    ["stringValue", 17, "string"],
    ["bytesValue", 18, "bytes"],
    ["referenceValue", 5, "string"],
    ["geoPointValue", 8, "LatLng"],
    ["arrayValue", 9, "ArrayValue"],
    ["mapValue", 6, "MapValue"],
  ],
  LatLng: [
    ["latitude", 1, "double"],
    ["longitude", 2, "double"],
  ],
  ArrayValue: [["values", 1, "*Value"]],
  MapValue: [["fields", 1, "%Value"]],
  DocumentMask: [["fieldPaths", 1, "*string"]],
  Precondition: [
    ["exists", 1, "bool"],
    ["updateTime", 2, "time"],
  ],
  Write: [
    ["update", 1, "Document"],
    ["delete", 2, "string"],
    ["transform", 6, "DocumentTransform"],
    ["updateMask", 3, "DocumentMask"],
    ["updateTransforms", 7, "*FieldTransform"],
    ["currentDocument", 4, "Precondition"],
  ],
  DocumentTransform: [
    ["document", 1, "string"],
    ["fieldTransforms", 2, "*FieldTransform"],
  ],
  FieldTransform: [
    ["fieldPath", 1, "string"],
    ["setToServerValue", 2, "Server"],
    ["increment", 3, "Value"],
    ["maximum", 4, "Value"],
    ["minimum", 5, "Value"],
    ["appendMissingElements", 6, "ArrayValue"],
    ["removeAllFromArray", 7, "ArrayValue"],
  ],
  WriteResult: [
    ["updateTime", 1, "time"],
    ["transformResults", 2, "*Value"],
  ],
  StructuredQuery: [
    ["select", 1, "Projection"],
    ["from", 2, "*CollectionSelector"],
    ["where", 3, "Filter"],
    ["orderBy", 4, "*Order"],
    ["startAt", 7, "Cursor"],
    ["endAt", 8, "Cursor"],
    ["offset", 6, "int32"],
    ["limit", 5, "Int32Value"],
  ],
  Projection: [["fields", 2, "*FieldReference"]],
  CollectionSelector: [
    ["collectionId", 2, "string"],
    ["allDescendants", 3, "bool"],
  ],
  Filter: [
    ["compositeFilter", 1, "CompositeFilter"],
    ["fieldFilter", 2, "FieldFilter"],
    ["unaryFilter", 3, "UnaryFilter"],
  ],
  CompositeFilter: [
    ["op", 1, "Both"],
    ["filters", 2, "*Filter"],
  ],
  FieldFilter: [
    ["field", 1, "FieldReference"],
    ["op", 2, "Op"],
    ["value", 3, "Value"],
  ],
  UnaryFilter: [
    ["op", 1, "Unary"],
    ["field", 2, "FieldReference"],
  ],
  FieldReference: [["fieldPath", 2, "string"]],
  Order: [
    ["field", 1, "FieldReference"],
    ["direction", 2, "Direction"],
  ],
  Cursor: [
    ["values", 1, "*Value"],
    ["before", 2, "bool"],
  ],
  Int32Value: [["value", 1, "int32"]],
  StructuredAggregationQuery: [
    ["structuredQuery", 1, "StructuredQuery"],
    ["aggregations", 3, "*Aggregation"],
  ],
  Aggregation: [
    ["count", 1, "Count"],
    ["sum", 2, "Sum"],
    ["avg", 3, "Avg"],
    ["alias", 7, "string"],
  ],
  Count: [],
  Sum: [["field", 1, "FieldReference"]],
  Avg: [["field", 1, "FieldReference"]],
  AggregationResult: [["aggregateFields", 2, "%Value"]],
  Target: [
    ["query", 2, "QueryTarget"],
    ["documents", 3, "DocumentsTarget"],
    ["resumeToken", 4, "bytes"],
    ["targetId", 5, "int32"],
    ["once", 6, "bool"],
  ],
  QueryTarget: [
    ["parent", 1, "string"],
    ["structuredQuery", 2, "StructuredQuery"],
  ],
  DocumentsTarget: [["documents", 2, "*string"]],
  TargetChange: [
    ["targetChangeType", 1, "Change"],
    ["targetIds", 2, "*int32"],
    ["resumeToken", 4, "bytes"],
    ["readTime", 6, "time"],
  ],
  DocumentChange: [
    ["document", 1, "Document"],
    ["targetIds", 5, "*int32"],
    ["removedTargetIds", 6, "*int32"],
  ],
  DocumentDelete: [
    ["document", 1, "string"],
    ["removedTargetIds", 6, "*int32"],
    ["readTime", 4, "time"],
  ],
  DocumentRemove: [
    ["document", 1, "string"],
    ["removedTargetIds", 2, "*int32"],
    ["readTime", 4, "time"],
  ],
  GetDocumentRequest: [
    ["name", 1, "string"],
    ["mask", 2, "DocumentMask"],
  ],
  ListDocumentsRequest: [
    ["parent", 1, "string"],
    ["collectionId", 2, "string"],
    ["pageSize", 3, "int32"],
  ],
  ListDocumentsResponse: [["documents", 1, "*Document"]],
  ListCollectionIdsRequest: [["parent", 1, "string"]],
  ListCollectionIdsResponse: [["collectionIds", 1, "*string"]],
  BatchGetDocumentsRequest: [
    ["database", 1, "string"],
    ["documents", 2, "*string"],
    ["mask", 3, "DocumentMask"],
    ["newTransaction", 5, "Count"],
  ],
  BatchGetDocumentsResponse: [
    ["found", 1, "Document"],
    ["missing", 2, "string"],
    ["transaction", 3, "bytes"],
    ["readTime", 4, "time"],
  ],
  BeginTransactionRequest: [["database", 1, "string"]],
  BeginTransactionResponse: [["transaction", 1, "bytes"]],
  CommitRequest: [
    ["database", 1, "string"],
    ["writes", 2, "*Write"],
  ],
  CommitResponse: [
    ["writeResults", 1, "*WriteResult"],
    ["commitTime", 2, "time"],
  ],
  BatchWriteRequest: [
    ["database", 1, "string"],
    ["writes", 2, "*Write"],
  ],
  BatchWriteResponse: [
    ["writeResults", 1, "*WriteResult"],
    ["status", 2, "*Count"],
  ],
  RollbackRequest: [["database", 1, "string"]],
  Empty: [],
  RunQueryRequest: [
    ["parent", 1, "string"],
    ["structuredQuery", 2, "StructuredQuery"],
    ["newTransaction", 6, "Count"],
  ],
  RunQueryResponse: [
    ["document", 1, "Document"],
    ["transaction", 2, "bytes"],
    ["readTime", 3, "time"],
  ],
  RunAggregationQueryRequest: [
    ["parent", 1, "string"],
    ["structuredAggregationQuery", 2, "StructuredAggregationQuery"],
  ],
  RunAggregationQueryResponse: [
    ["result", 1, "AggregationResult"],
    ["readTime", 3, "time"],
  ],
  WriteRequest: [
    ["database", 1, "string"],
    ["streamId", 2, "string"],
    ["writes", 3, "*Write"],
    ["streamToken", 4, "bytes"],
  ],
  WriteResponse: [
    ["streamId", 1, "string"],
    ["streamToken", 2, "bytes"],
    ["writeResults", 3, "*WriteResult"],
    ["commitTime", 4, "time"],
  ],
  ListenRequest: [
    ["database", 1, "string"],
    ["addTarget", 2, "Target"],
    ["removeTarget", 3, "int32"],
  ],
  ListenResponse: [
    ["targetChange", 2, "TargetChange"],
    ["documentChange", 3, "DocumentChange"],
    ["documentDelete", 4, "DocumentDelete"],
    ["documentRemove", 6, "DocumentRemove"],
  ],
};

// ── Messages ──

const varint = (n: bigint): Buffer => {
  const out: number[] = [];
  let left = BigInt.asUintN(64, n);
  do {
    out.push(Number(left & 0x7fn) | (left > 0x7fn ? 0x80 : 0));
    left >>= 7n;
  } while (left);
  return Buffer.from(out);
};
const sized = (b: Buffer) => Buffer.concat([varint(BigInt(b.length)), b]);
const tag = (n: number, wire: number) => varint(BigInt((n << 3) | wire));

function one(n: number, type: string, v: unknown): Buffer {
  if (type === "string") return Buffer.concat([tag(n, 2), sized(Buffer.from(String(v)))]);
  if (type === "bytes") return Buffer.concat([tag(n, 2), sized(Buffer.from(String(v), "base64"))]);
  if (type === "bool") return Buffer.concat([tag(n, 0), Buffer.from([v ? 1 : 0])]);
  if (type === "int32" || type === "int64") return Buffer.concat([tag(n, 0), varint(BigInt(v as string | number))]);
  if (type === "double") {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(Number(v));
    return Buffer.concat([tag(n, 1), b]);
  }
  if (type === "time") {
    const ms = Date.parse(String(v));
    const seconds = Math.floor(ms / 1000);
    return Buffer.concat([tag(n, 2), sized(Buffer.concat([one(1, "int64", seconds), one(2, "int32", (ms - seconds * 1000) * 1_000_000)]))]);
  }
  const words = ENUMS[type];
  if (words) return Buffer.concat([tag(n, 0), varint(BigInt(Object.keys(words).find((k) => words[Number(k)] === v) ?? 0))]);
  return Buffer.concat([tag(n, 2), sized(encode(type, v as Json))]);
}
export function encode(type: string, m: Json): Buffer {
  const out: Buffer[] = [];
  for (const [name, n, kind] of SHAPES[type]!) {
    const v = m[name];
    // Nothing in a value is a value of its own.
    if (v === undefined || (v === null && kind !== "Null")) continue;
    if (kind[0] === "*") for (const x of v as unknown[]) out.push(one(n, kind.slice(1), x));
    else if (kind[0] === "%")
      for (const [k, x] of Object.entries(v as Json)) out.push(tag(n, 2), sized(Buffer.concat([one(1, "string", k), one(2, kind.slice(1), x)])));
    else out.push(one(n, kind, v));
  }
  return Buffer.concat(out);
}

function* parts(b: Buffer): Generator<[number, number | bigint | Buffer]> {
  let at = 0;
  const number = () => {
    let [n, shift] = [0n, 0n];
    for (;;) {
      const x = b[at++]!;
      n |= BigInt(x & 0x7f) << shift;
      if (x < 0x80) return n;
      shift += 7n;
    }
  };
  while (at < b.length) {
    const key = Number(number());
    const wire = key & 7;
    if (wire === 0) yield [key >> 3, number()];
    else {
      const size = wire === 1 ? 8 : wire === 5 ? 4 : Number(number());
      yield [key >> 3, b.subarray(at, (at += size))];
    }
  }
}
function read(type: string, v: number | bigint | Buffer): unknown {
  if (typeof v !== "bigint" && typeof v !== "number") {
    if (type === "string") return v.toString();
    if (type === "bytes") return v.toString("base64");
    if (type === "double") return v.readDoubleLE();
    if (type === "time") {
      let ms = 0;
      for (const [n, x] of parts(v)) ms += n === 1 ? Number(BigInt.asIntN(64, x as bigint)) * 1000 : Number(x) / 1_000_000;
      return new Date(ms).toISOString();
    }
    return decode(type, v);
  }
  const n = BigInt.asIntN(64, BigInt(v));
  return type === "Null" ? null : type === "bool" ? n !== 0n : type === "int64" ? String(n) : (ENUMS[type]?.[Number(n)] ?? Number(n));
}
export function decode(type: string, b: Buffer): Json {
  const out: Json = {};
  const shape = SHAPES[type]!;
  for (const [n, v] of parts(b)) {
    const f = shape.find((x) => x[1] === n);
    if (!f) continue;
    const [name, , kind] = f;
    if (kind[0] === "%") {
      const [k, x] = [...parts(v as Buffer)].map((p) => p[1]) as [Buffer, Buffer];
      (out[name] ??= {}) as Json;
      (out[name] as Json)[k.toString()] = decode(kind.slice(1), x ?? Buffer.alloc(0));
    } else if (kind[0] === "*") {
      const list = (out[name] ??= []) as unknown[];
      list.push(read(kind.slice(1), v));
    } else out[name] = read(kind, v);
  }
  return out;
}

// ── Calls ──

const ANSWERS: Record<string, string> = { GetDocument: "Document", Rollback: "Empty" };

/** Listens as Firestore's emulator does, on a port of this computer. */
export function firestoreServer(store: Store, port = 0): Promise<number> {
  const server = createServer();
  server.on("error", () => undefined);
  server.on("sessionError", () => undefined);
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const method = String(headers[":path"]).split("/").at(-1)!;
    const [asks, says] = [`${method}Request`, ANSWERS[method] ?? `${method}Response`];
    const send = (m: Json) => {
      if (stream.destroyed || stream.writableEnded) return;
      const body = encode(says, m);
      const head = Buffer.alloc(5);
      head.writeUInt32BE(body.length, 1);
      stream.write(Buffer.concat([head, body]));
    };
    let status = { "grpc-status": "0", "grpc-message": "" };
    stream.on("error", () => undefined);
    stream.respond({ ":status": 200, "content-type": "application/grpc+proto" }, { waitForTrailers: true });
    stream.on("wantTrailers", () => stream.sendTrailers(status));
    const fail = (code: number, text: string) => {
      status = { "grpc-status": String(code), "grpc-message": encodeURIComponent(text) };
      stream.end();
    };
    if (!SHAPES[asks]) return fail(12, `${method} is not here`);
    const line = method === "Listen" || method === "Write" ? store.open(method, randomBytes(12).toString("hex"), send) : null;
    if (line) stream.on("close", () => line.close());
    let held: Buffer = Buffer.alloc(0);
    stream.on("data", (d: Buffer) => {
      held = Buffer.concat([held, d]);
      while (held.length >= 5 && held.length >= 5 + held.readUInt32BE(1)) {
        const size = held.readUInt32BE(1);
        try {
          const m = decode(asks, held.subarray(5, 5 + size));
          held = held.subarray(5 + size);
          if (line) line.hear(m);
          else {
            const about = String(m.parent ?? m.database ?? m.name);
            const root = /^projects\/[^/]+\/databases\/[^/]+/.exec(about)?.[0] ?? about;
            const out = store.once(method[0]!.toLowerCase() + method.slice(1), `${root}/documents`, about.slice(root.length + "/documents/".length), m);
            if (!out) return fail(5, "Not found");
            for (const a of [out].flat()) send(a);
            stream.end();
          }
        } catch (e) {
          return fail(13, (e as Error).message);
        }
      }
    });
    stream.on("end", () => line && stream.end());
  });
  return new Promise((done, no) => {
    server.once("error", no);
    server.listen(port, "127.0.0.1", () => done((server.address() as { port: number }).port));
  });
}
