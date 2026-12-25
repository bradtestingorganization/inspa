// The stand-ins for databases that keep documents, and for MySQL, told in SQLite's words.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:http2";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { refreshSampleModel } from "@inspa/data/node";
import { packagesToBuild } from "../workspace-builds.js";
import { appwriteModels, appwriteValue } from "./appwrite.js";
import { appwrite, readQuery, select } from "./appwrite-server.js";
import { findDatabase } from "./database.js";
import { fillDatabase, learnTables, pageExamples } from "./fill.js";
import { find, Store, toValue, fromValue, write } from "./firebase.js";
import { decode, encode, firestoreServer } from "./firestore-wire.js";
import { codeModels, prismaModels } from "./mongo-models.js";
import { query, split, tables } from "./mysql-dialect.js";
import { readSettings } from "./settings.js";

const made: string[] = [];
function app(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-documents-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("MySQL's language", () => {
  it("makes its tables", () => {
    const db = new DatabaseSync(":memory:");
    for (const s of tables(
      `CREATE TABLE \`users\` (\`id\` int AUTO_INCREMENT NOT NULL, \`name\` varchar(255) DEFAULT 'a, b', \`role\` ENUM('admin','user') NOT NULL DEFAULT 'user', \`at\` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), CONSTRAINT \`users_id\` PRIMARY KEY(\`id\`), UNIQUE INDEX \`u\`(\`name\`)) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
       CREATE TABLE posts (id bigint unsigned not null auto_increment primary key, user_id int not null, KEY k (user_id), CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE) ENGINE=InnoDB;`,
    ))
      db.exec(s);
    db.exec("insert into users (role) values ('admin'); insert into posts (user_id) values (1)");
    expect(db.prepare("select id, name, role from users").all()).toEqual([{ id: 1, name: "a, b", role: "admin" }]);
    expect(() => db.exec("insert into users (role) values ('user')")).toThrow(/UNIQUE/);
    db.close();
  });
  it("asks with its quotes", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("create table t (a text, n int); insert into t values ('It''s', 1)");
    expect(db.prepare(query("select `a` from `t` where `a` = 'It\\'s' and `n` = 1")).all()).toEqual([{ a: "It's" }]);
    db.close();
  });
  it("splits a script where statements end", () => {
    expect(split("insert into a values ('x;y'); select 1").map((s) => s.trim())).toEqual(["insert into a values ('x;y')", "select 1"]);
  });
});

describe("what an app's documents look like", () => {
  const models = async (code: string) => codeModels([path.join(app({ "models.ts": code }), "models.ts")]);
  it("is read from Mongoose", async () => {
    const [post] = await models(
      `import mongoose from "mongoose";\nconst Post = new mongoose.Schema({ title: { type: String, required: true }, likes: Number, by: { type: mongoose.Schema.Types.ObjectId, ref: "User" } }, { timestamps: true });\nexport default mongoose.model("Post", Post);`,
    );
    expect(post).toMatchObject({ model: "Post", collection: "posts" });
    const fields = Object.fromEntries(post!.fields.map((f) => [f.name, f]));
    expect(fields.title).toMatchObject({ required: true });
    expect(fields.by).toMatchObject({ to: "User" });
    expect(fields.createdAt).toBeDefined();
  });
  it("is read from Prisma", () => {
    const [user] = prismaModels(`model User {\n  id String @id @default(auto()) @map("_id") @db.ObjectId\n  email String @unique\n}`);
    expect(user).toMatchObject({ model: "User" });
    expect(user!.fields.map((f) => f.name)).toContain("email");
  });
});

describe("Firestore", () => {
  const root = "projects/p/databases/(default)/documents";
  const seeded = () => {
    const docs = new Map();
    write(
      docs,
      ["a", "b", "c"].map((id, n) => ({ update: { name: `${root}/posts/${id}`, fields: { n: toValue(n), tags: toValue([id]) } } })),
      "2026-01-01T00:00:00.000Z",
    );
    return docs;
  };
  const where = (fieldPath: string, op: string, value: unknown) => ({ fieldFilter: { field: { fieldPath }, op, value: toValue(value) } });
  const ids = (list: Array<{ path: string }>) => list.map((d) => d.path);

  it("finds, orders and limits", () => {
    const docs = seeded();
    const from = [{ collectionId: "posts" }];
    expect(ids(find(docs, "", { from, where: where("n", "GREATER_THAN", 0) }, root))).toEqual(["posts/b", "posts/c"]);
    expect(ids(find(docs, "", { from, where: where("tags", "ARRAY_CONTAINS", "a") }, root))).toEqual(["posts/a"]);
    expect(ids(find(docs, "", { from, orderBy: [{ field: { fieldPath: "n" }, direction: "DESCENDING" }], limit: 2 }, root))).toEqual(["posts/c", "posts/b"]);
  });
  it("counts on what is there, and says what it came to", () => {
    const docs = seeded();
    const at = "2026-01-02T00:00:00.000Z";
    const said = write(
      docs,
      [{ update: { name: `${root}/posts/c`, fields: {} }, updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: "n", increment: toValue(1) }] }],
      at,
    );
    expect(fromValue(said[0]![0]!)).toBe(3);
    expect(fromValue(docs.get("posts/c").fields.n)).toBe(3);
    expect(fromValue(docs.get("posts/c").fields.tags)).toEqual(["c"]);
  });
  it("says the same on the wire", () => {
    const doc = {
      name: `${root}/posts/a`,
      fields: { n: { integerValue: "-5" }, on: { booleanValue: true }, map: { mapValue: { fields: { x: { doubleValue: 1.5 } } } }, none: { nullValue: null } },
      updateTime: "2026-01-02T03:04:05.678Z",
    };
    expect(decode("Document", encode("Document", doc))).toEqual(doc);
  });
  it("answers a server's library", async () => {
    const store = new Store(app({}));
    const port = await firestoreServer(store);
    const line = connect(`http://127.0.0.1:${port}`);
    const call = (method: string, body: Record<string, unknown>, says: string) =>
      new Promise<{ status: string; body: Record<string, unknown> }>((yes, no) => {
        const s = line.request({ ":method": "POST", ":path": `/google.firestore.v1.Firestore/${method}`, "content-type": "application/grpc" });
        const got: Buffer[] = [];
        let status = "";
        s.on("trailers", (t) => (status = String(t["grpc-status"])));
        s.on("data", (d: Buffer) => got.push(d));
        s.on("error", no);
        s.on("end", () => {
          const all = Buffer.concat(got);
          yes({ status, body: all.length ? decode(says, all.subarray(5, 5 + all.readUInt32BE(1))) : {} });
        });
        const b = encode(`${method}Request`, body);
        const head = Buffer.alloc(5);
        head.writeUInt32BE(b.length, 1);
        s.end(Buffer.concat([head, b]));
      });
    try {
      const name = `${root}/posts/new`;
      const commit = await call(
        "Commit",
        { database: "projects/p/databases/(default)", writes: [{ update: { name, fields: { t: { stringValue: "hi" } } } }] },
        "CommitResponse",
      );
      expect(commit.status).toBe("0");
      expect((await call("GetDocument", { name }, "Document")).body).toMatchObject({ name, fields: { t: { stringValue: "hi" } } });
      expect((await call("GetDocument", { name: `${root}/posts/nope` }, "Document")).status).toBe("5");
    } finally {
      line.destroy();
    }
  });
});

describe("Appwrite", () => {
  it("reads both ways of asking", () => {
    expect(readQuery('{"method":"equal","attribute":"a","values":["b"]}')).toEqual({ method: "equal", attribute: "a", values: ["b"] });
    expect(readQuery('equal("a", ["b"])')).toEqual({ method: "equal", attribute: "a", values: ["b"] });
    expect(readQuery("limit(5)")).toEqual({ method: "limit", values: [5] });
    expect(readQuery("what")).toBeNull();
  });
  it("finds, orders and pages, and says how many there are", () => {
    const docs = [1, 2, 3].map((n) => ({ $id: `d${n}`, n, by: { $id: n === 1 ? "me" : "you" } }));
    const ask = (...q: string[]) =>
      select(
        docs,
        q.map((x) => readQuery(x)!),
      );
    expect(ask('equal("by", ["you"])', 'orderDesc("n")', "limit(1)")).toEqual({ total: 2, list: [docs[2]] });
    expect(ask('cursorAfter("d1")').list).toEqual(docs.slice(1));
  });
  it("keeps what an app writes", () => {
    const answer = appwrite(app({}));
    const at = "/databases/main/collections/notes/documents";
    const none = new URLSearchParams();
    const put = answer("POST", at, none, { documentId: "unique()", data: { text: "hi" } }, true);
    expect(put.status).toBe(201);
    const { $id } = put.body as { $id: string };
    expect(answer("GET", `${at}/${$id}`, none, {}, true).body).toMatchObject({ text: "hi", $collectionId: "notes" });
    expect(answer("GET", `${at}/other`, none, {}, true).status).toBe(404);
  });
  it("learns the collections from its calls", async () => {
    const dir = app({
      "db.ts": `import { Databases } from "node-appwrite";\nexport interface Patient { name: string; age: number }\nexport const add = (d: Databases, p: Patient) => d.createDocument(process.env.DATABASE_ID!, process.env.PATIENT_COLLECTION_ID!, "unique()", { ...p });\n`,
    });
    const models = appwriteModels(await codeModels([path.join(dir, "db.ts")]), []);
    const id = appwriteValue("PATIENT_COLLECTION_ID", "collection", "");
    expect(models.map((m) => m.collection)).toContain(id);
  });
});

describe("which stand-in a project gets", () => {
  it("is told by what it uses", () => {
    const uses = (deps: object, files: Record<string, string> = {}) =>
      findDatabase([app({ "package.json": JSON.stringify({ dependencies: deps }), ...files })])?.engine;
    expect(uses({ mongoose: "8" })).toBe("mongodb");
    expect(uses({ "@prisma/client": "5" }, { "prisma/schema.prisma": `datasource db {\n  provider = "mysql"\n  url = env("DATABASE_URL")\n}\n` })).toBe(
      "mysql",
    );
  });
  it("gives an Appwrite app its settings", () => {
    const dir = app({
      "package.json": `{"dependencies":{"appwrite":"17"}}`,
      "lib/config.ts": `import { Client } from "appwrite";\nexport const c = new Client().setEndpoint(process.env.NEXT_PUBLIC_ENDPOINT!).setProject(process.env.PROJECT_ID!);\nexport const p = process.env.PATIENT_COLLECTION_ID!;\n`,
    });
    expect(readSettings([dir], {}).appwrite).toMatchObject({ NEXT_PUBLIC_ENDPOINT: "endpoint", PROJECT_ID: "project", PATIENT_COLLECTION_ID: "collection" });
  });
});

describe("an app's own packages", () => {
  it("are built when their files are not there, each after those it uses", () => {
    const dir = app({
      "package.json": `{"workspaces":["apps/*","packages/*"]}`,
      "apps/web/package.json": `{"name":"web","dependencies":{"@x/ui":"*","@x/done":"*"}}`,
      "packages/ui/package.json": `{"name":"@x/ui","main":"dist/index.js","scripts":{"build":"tsc"},"dependencies":{"@x/base":"*"}}`,
      "packages/base/package.json": `{"name":"@x/base","main":"dist/index.js","scripts":{"build":"tsc"}}`,
      "packages/done/package.json": `{"name":"@x/done","main":"dist/index.js","scripts":{"build":"tsc"}}`,
      "packages/done/dist/index.js": "",
    });
    expect(packagesToBuild(path.join(dir, "apps/web")).map((d) => path.basename(d))).toEqual(["base", "ui"]);
  });
});

describe("filling a database of documents", () => {
  it("links its records, and finds an address for a page about one of them", async () => {
    const field = (name: string, kind: string, more: object = {}) => ({ name, kind, required: true, ...more });
    const id = field("$id", "oid", { hasDefault: true });
    const models = [
      { model: "User", collection: "users", fields: [id, field("name", "text"), field("email", "text")] },
      { model: "Post", collection: "posts", fields: [id, field("title", "text"), field("latlng", "list"), field("userId", "id", { to: "User" })] },
      { model: "Vote", collection: "votes", fields: [id, field("type", "text", { choices: ["user", "post"] }), field("typeId", "text")] },
    ];
    const root = app({
      "package.json": "{}",
      ".inspa/stand-in/note.json": JSON.stringify({ settings: [], database: "appwrite" }),
      ".inspa/stand-in/models.json": JSON.stringify(models),
    });
    expect(await learnTables(root)).toBe(3);
    await refreshSampleModel(path.join(root, ".inspa/sample-data"), root);
    const filled = await fillDatabase(root);
    expect(filled!.rows).toBeGreaterThan(10);
    const kept = Object.entries(
      JSON.parse(readFileSync(path.join(root, ".inspa/stand-in/appwrite.json"), "utf8")) as Record<string, { fields: Record<string, string> }>,
    );
    const of = (name: string) => kept.filter(([at]) => at.startsWith(`${name}/`)).map(([at, d]) => ({ id: at.split("/")[1]!, ...d.fields }));
    const ids = { user: of("users").map((d) => d.id), post: of("posts").map((d) => d.id) };
    for (const p of of("posts") as Array<Record<string, string>>) expect(ids.user).toContain(p.userId);
    expect((of("posts")[0] as unknown as { latlng: number[] }).latlng).toHaveLength(2);
    for (const v of of("votes") as Array<Record<string, string>>) expect(ids[v.type as "user" | "post"]).toContain(v.typeId);
    const examples = await pageExamples(root, ["/posts/:id", "/u/:userId", "/x/:thing"]);
    expect(ids.post).toContain(examples["/posts/:id"]!.split("/").at(-1));
    expect(ids.user).toContain(examples["/u/:userId"]!.split("/").at(-1));
    expect(examples["/x/:thing"]).toBeUndefined();
  });
});
