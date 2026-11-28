/** The one redactor (#1575): what it takes out, in every spelling, and what it leaves. */
import { describe, expect, it } from "vitest";
import { createRedactor, diagnoseStartFailure, memoryProjectFiles, MIN_SECRET_LENGTH, parseEnvFile } from "./index.js";
import { fakeCredentialUrl, fakePemHeader, fakePrivateKey } from "../../test-secrets.js";

// Put together at run time, so no secret scanner takes these made-up values for real keys.
const j = (...parts: string[]) => parts.join("");
const BEARER = j("abcdef", "1234567890");
const API_KEY = j("9f8e7d", "6c5b4a");
const PEM_1 = "MIIEvQIB".repeat(4);
const PEM_2 = "BKcwggSj".repeat(3);
const DB_URL = fakeCredentialUrl("postgres", "shop", "dbpassw0rd", "db.internal:5432/shop");
const STRIPE = j("sk_", "live_", "51QaFAKEfakeFAKEfake9911");
const SHORT = "hunter2";
const MULTI_LINE_2 = "line2secretXYZ";
const PROD = "prodOnlySecretValue123";
const TEST_ONLY = "testOnlyValue456";
const STAGING = "stagingOnly789xyz";
const SHELL = j("shell_tok_", "ABCDEFGH12345678");
const JWT = j("eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV");
const SPECIAL = "p@ss w/rd&1";
const QUOTED = 'say "hi" there';

const FILES = memoryProjectFiles({
  "package.json": "{}",
  ".env": [
    `STRIPE_SECRET_KEY=${STRIPE}`,
    `SHORTPW=${SHORT}`,
    `MULTI="line1\\n${MULTI_LINE_2}"`,
    `SPECIAL='${SPECIAL}'`,
    `GREETING="say \\"hi\\" there"`,
    `DATABASE_URL=${DB_URL}`,
    `WEBHOOK=https://hooks.example.com/services/T00000000/B00000000/abcdefghijklmnopqrstuvwx`,
    `export EXPORTED=exportedValue99 # a comment`,
    "PORT=5432",
    "NODE_ENV=development",
    "DEBUG=true",
    "API_URL=http://localhost:3000",
    "LOG_DIR=./logs/app",
    "PIN=123",
    "TAG=abc",
    "TINY=z9",
    "ONE=a",
  ].join("\n"),
  ".env.production": `PROD_KEY=${PROD}\n`,
  ".env.test": `TEST_KEY=${TEST_ONLY}\n`,
  ".env.staging.local": `STAGING_KEY=${STAGING}\n`,
  ".env.example": "EXAMPLE_KEY=pastedRealKey4242\n",
  "src/.env": "NESTED=notReadNestedValue\n",
});
const ENV = { SHELL_TOKEN: SHELL, HOME: "/Users/dev", LANG: "en_US.UTF-8", EDITOR: "codium", RANDOM_LOOKING: "a8f3k29dk2j4h5g6f7d8s9a0", PWD: "/Users/dev/app", GITHUB_API_URL: "https://api.github.com" };

const redact = createRedactor({ files: FILES, env: ENV });

interface Row {
  name: string;
  input: string;
  /** Must not be in the result. */
  gone: string[];
  /** The whole result, when it is worth pinning. */
  output?: string;
  /** Must still be in the result. */
  kept?: string[];
}

const REDACTED: Row[] = [
  // By known value: env files.
  { name: "a value of .env", input: `key is ${STRIPE}`, gone: [STRIPE], output: "key is <STRIPE_SECRET_KEY>" },
  { name: "a value under 8 characters", input: `password ${SHORT} rejected`, gone: [SHORT], output: "password <SHORTPW> rejected" },
  { name: "a multi-line value, printed as lines", input: `line1\n${MULTI_LINE_2}`, gone: [MULTI_LINE_2] },
  { name: "a multi-line value, as written in the file", input: `MULTI is line1\\n${MULTI_LINE_2}`, gone: [MULTI_LINE_2] },
  { name: "a value from .env.production", input: `prod ${PROD}`, gone: [PROD], output: "prod <PROD_KEY>" },
  { name: "a value from .env.test", input: `test ${TEST_ONLY}`, gone: [TEST_ONLY] },
  { name: "a value from any other .env.* file", input: `staging ${STAGING}`, gone: [STAGING] },
  { name: "a value from the example file", input: "example pastedRealKey4242", gone: ["pastedRealKey4242"] },
  { name: "a value after `export` and before a comment", input: "got exportedValue99", gone: ["exportedValue99"] },
  { name: "a quoted value", input: `password: "${SHORT}"`, gone: [SHORT] },
  { name: "a single-quoted value", input: `pw='${SPECIAL}'`, gone: [SPECIAL] },
  { name: "a URL-encoded value", input: `?pw=${encodeURIComponent(SPECIAL)}&x=1`, gone: [encodeURIComponent(SPECIAL), "p%40ss"] },
  { name: "a JSON-escaped value", input: JSON.stringify({ greeting: QUOTED }), gone: ['say \\"hi\\" there'] },
  { name: "an unescaped value", input: `greeting: ${QUOTED}`, gone: [QUOTED] },
  { name: "the password of a database URL, printed alone", input: "auth failed for password dbpassw0rd", gone: ["dbpassw0rd"] },
  { name: "a database URL", input: `connecting to ${DB_URL}`, gone: ["dbpassw0rd", "shop:"], output: "connecting to <DATABASE_URL>" },
  { name: "a webhook URL with a token in its path", input: "POST https://hooks.example.com/services/T00000000/B00000000/abcdefghijklmnopqrstuvwx", gone: ["abcdefghijklmnopqrstuvwx"] },
  {
    name: `a value under ${MIN_SECRET_LENGTH} characters, where it is shown as its variable's value (#1575)`,
    input: 'PIN=123 tag: abc "tag": "abc" --tag abc --tag=abc ?tag=abc TAG abc',
    gone: ["123", " abc", "=abc", '"abc"'],
    output: 'PIN=<PIN> tag: <TAG> "tag": "<TAG>" --tag <TAG> --tag=<TAG> ?tag=<TAG> TAG <TAG>',
  },
  { name: "a two-character value, shown as its value", input: "TINY=z9 sent", gone: ["z9"], output: "TINY=<TINY> sent" },
  // By known value: the environment.
  { name: "a token exported in the shell", input: `using ${SHELL}`, gone: [SHELL], output: "using <SHELL_TOKEN>" },
  { name: "a random-looking value of the environment", input: "id a8f3k29dk2j4h5g6f7d8s9a0", gone: ["a8f3k29dk2j4h5g6f7d8s9a0"] },
  // By pattern.
  { name: "an Authorization header", input: `Authorization: Bearer ${JWT}`, gone: [JWT], output: "Authorization: Bearer ***" },
  { name: "an authorization header in JSON", input: `{"authorization":"Basic dXNlcjpwYXNzd29yZA=="}`, gone: ["dXNlcjpwYXNzd29yZA"] },
  { name: "a bearer token on its own", input: `sent Bearer ${BEARER} to api`, gone: [BEARER], output: "sent Bearer *** to api" },
  { name: "a JSON web token", input: `token ${JWT} expired`, gone: [JWT] },
  { name: "a cookie header", input: "Cookie: sid=s%3Aabcdefgh.ijklmnop; theme=dark", gone: ["abcdefgh"] },
  { name: "an x-api-key header", input: `x-api-key: ${API_KEY}`, gone: [API_KEY] },
  { name: "a Stripe key that is in no env file", input: `key ${j("sk_", "test_", "4eC39HqLyjWDarjtT1zdp7dc")}`, gone: ["4eC39HqLyjWDarjtT1zdp7dc"] },
  { name: "a GitHub token", input: `remote: ${j("gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789")}`, gone: ["abcdefghijklmnopqrstuvwxyz0123456789"] },
  { name: "an OpenAI-style key", input: `OPENAI key ${j("sk", "-proj-", "abcdefghijklmnop1234")}`, gone: ["abcdefghijklmnop1234"] },
  { name: "an AWS access key id", input: `aws ${j("AKIA", "IOSFODNN7EXAMPLE")}`, gone: ["IOSFODNN7EXAMPLE"] },
  { name: "a Slack token", input: `slack ${j("xox", "b-", "1234567890-abcdefghij")}`, gone: ["1234567890-abcdefghij"] },
  { name: "credentials in a URL", input: `GET ${fakeCredentialUrl("https", "admin", "letmein99", "internal.example.com/x")}`, gone: ["letmein99", "admin:"], output: "GET https://***:***@internal.example.com/x" },
  { name: "a token as the user of a URL", input: "clone https://tokenvalue1234@git.example.com/r.git", gone: ["tokenvalue1234"] },
  { name: "NAME=value for a name that says secret", input: "CLIENT_SECRET=zzTopSecretzz PORT=3000", gone: ["zzTopSecretzz"], output: "CLIENT_SECRET=*** PORT=3000" },
  { name: "a password in a printed object", input: `{ user: 'app', password: 'opensesame1' }`, gone: ["opensesame1"], kept: ["user: 'app'"] },
  {
    name: "a PEM private key, line count kept",
    input: `key:\n${fakePrivateKey(`${PEM_1}\n${PEM_2}`)}\ndone`,
    gone: [PEM_1, PEM_2],
    output: `key:\n${fakePemHeader()} ***\n***\n***\n***\ndone`,
  },
];

/** Deliberately left as it is; the reason is in the header of ./redact.ts. */
const KEPT: { name: string; input: string }[] = [
  { name: "a port from .env", input: "connect ECONNREFUSED 127.0.0.1:5432" },
  { name: "a mode from .env", input: "running in development mode, DEBUG=true" },
  { name: "an address with no credentials", input: "Local: http://localhost:3000/" },
  { name: "a path from .env", input: "writing to ./logs/app" },
  { name: `a value under ${MIN_SECRET_LENGTH} characters anywhere but as its variable's value`, input: "PIN 1234 and tag abc, (abc) /abc/ abcd x-abc abc.js code z9 sent" },
  { name: "a value of one character", input: "a b c 1 2 3" },
  { name: "the environment's ordinary values", input: "cwd /Users/dev/app, home /Users/dev, lang en_US.UTF-8, editor codium, api https://api.github.com" },
  { name: "an error that only talks about a token", input: "TypeError: token is not a function" },
  { name: "an error about a key that is not a value", input: "Error: license key expired" },
  { name: "code, not a value", input: "const token = getToken(req)" },
  { name: "an env file below the project folder", input: "nested notReadNestedValue" },
  { name: "a missing value", input: "password: undefined, secret: null" },
];

describe("createRedactor", () => {
  describe("token-like pieces of a secret-named value (#1444)", () => {
    const g = ["Gx7", "Kq2", "Lm9", "Pw4", "Zr"].join("");
    it("the reviewer's case: API_SECRET=/keys/<G> in .env and `vite --base /srv/<G>/`", () => {
      const r = createRedactor({ files: memoryProjectFiles({ ".env": `API_SECRET=/keys/${g}\n` }) });
      expect(r(`vite --base /srv/${g}/`)).toBe("vite --base /srv/<API_SECRET>/");
      expect(r("cd /keys && ls /srv/src")).toBe("cd /keys && ls /srv/src");
    });

    it("a URL-shaped secret: user and token are masked wherever they appear, the host is not", () => {
      const token = ["tk", "91fe", "3c7a", "b2d0"].join("");
      const r = createRedactor({ env: { REGISTRY_TOKEN_URL: `https://deploybot:${token}@registry.example.com/npm` } });
      const out = r(`login with ${token} at registry.example.com/npm`);
      expect(out).not.toContain(token);
      expect(out).toContain("registry.example.com/npm");
    });

    it("a secret that is an ordinary short word is masked only as its variable's value, never inside paths (#1575)", () => {
      const r = createRedactor({ files: memoryProjectFiles({ ".env": "API_SECRET=src\nAPP_NAME=keys\n", ".env.local": "OWNER=Users\n" }) });
      expect(r("ls src/App.tsx -> /Users/brad/red/src/App.tsx")).toBe("ls src/App.tsx -> /Users/brad/red/src/App.tsx");
      expect(r("reading /Users/brad/keys/dev.json")).toBe("reading /Users/brad/keys/dev.json");
      expect(r("API_SECRET=src secret=src")).toBe("API_SECRET=<API_SECRET> secret=***");
      expect(r("OWNER: Users, app_name=keys")).toBe("OWNER: <OWNER>, app_name=<APP_NAME>");
    });

    it("does not over-mask the project path", () => {
      const project = "/Users/dee/Projects/shop-frontend";
      const r = createRedactor({ env: { SIGNING_KEY: `${project}/certs/${g}.pem`, PWD: project } });
      expect(r(`in ${project}/src`)).toBe(`in ${project}/src`);
      expect(r(`cert ${g}.pem`)).not.toContain(g);
    });
  });

  it("masks a secret-named variable's value even when it is a path; PWD and other paths stay (#1444)", () => {
    const token = ["tk", "5a8c2e4f6b1d3970"].join("");
    const r = createRedactor({
      env: { SIGNING_KEY_FILE: `/keys/${token}`, PWD: "/Users/dee/my shop", HOME: "/Users/dee" },
      files: memoryProjectFiles({ ".env": `TLS_CERT=/certs/${token}.pem\n` }),
    });
    expect(r(`key /keys/${token} cert /certs/${token}.pem in /Users/dee/my shop`)).toBe("key <SIGNING_KEY_FILE> cert <TLS_CERT> in /Users/dee/my shop");
    expect(r("home /Users/dee")).toBe("home /Users/dee");
  });

  it.each(REDACTED)("takes out $name", (row) => {
    const out = redact(row.input);
    for (const secret of row.gone) expect(out).not.toContain(secret);
    if (row.output !== undefined) expect(out).toBe(row.output);
    for (const kept of row.kept ?? []) expect(out).toContain(kept);
    expect(out.split("\n")).toHaveLength(row.input.split("\n").length);
  });

  it.each(KEPT)("leaves $name", (row) => {
    expect(redact(row.input)).toBe(row.input);
  });

  it("works with nothing to read: patterns only", () => {
    const plain = createRedactor();
    expect(plain(`Authorization: Bearer ${JWT}`)).toBe("Authorization: Bearer ***");
    expect(plain(`value ${SHORT}`)).toBe(`value ${SHORT}`);
  });

  it("never throws on files that cannot be read", () => {
    const broken = createRedactor({
      files: {
        readFile: () => {
          throw new Error("EACCES");
        },
        list: () => {
          throw new Error("EACCES");
        },
      },
    });
    expect(broken("x")).toBe("x");
  });

  it("reads dotenv syntax: quotes, escapes, export, comments, values over several lines", () => {
    const parsed = parseEnvFile('A=plain # note\nexport B="two\\nlines"\nC=\'raw\\n\'\nD="first\nsecond"\nE=\n');
    expect(parsed.map((e) => [e.name, e.value])).toEqual([
      ["A", "plain"],
      ["B", "two\nlines"],
      ["C", "raw\\n"],
      ["D", "first\nsecond"],
      ["E", ""],
    ]);
  });
});

describe("the reproduction of #1575, through diagnoseStartFailure", () => {
  it("prints none of the values in the unrecognised-output tail", () => {
    const output = [
      `stripe ${STRIPE}`,
      `short ${SHORT}`,
      `multi line1`,
      MULTI_LINE_2,
      `prod ${PROD}`,
      `shell ${SHELL}`,
      `Authorization: Bearer ${JWT}`,
      `db ${DB_URL}`,
      `api ${fakeCredentialUrl("https", "user", "apipass1", "api.example.com/v1")}`,
      "flux capacitor misaligned",
    ].join("\n");
    const d = diagnoseStartFailure({ output, exitCode: 3, files: FILES, env: ENV });
    expect(d.kind).toBe("unknown");
    const shown = [d.what, d.why, d.fix, ...d.evidence, ...d.lastError].join("\n");
    for (const secret of [STRIPE, SHORT, MULTI_LINE_2, PROD, SHELL, JWT, "dbpassw0rd", "apipass1"]) expect(shown).not.toContain(secret);
    expect(shown).toContain("flux capacitor misaligned");
    expect(d.evidence).toHaveLength(output.split("\n").length);
  });

  it("QA's matrix: no leak of 2, 3, 8 and 41-character or numeric secrets shown as values; paths stay readable (#1575)", () => {
    // Built at run time: values a scanner would not flag, but that are secrets all the same.
    const token41 = j("tk", "A9f3Kq2Lm7Pw4Zr8", "Xc1Vb6Nn5Mm0Qa2Ss3Dd4Ff5G");
    const session8 = j("S3ss", "k8yZ");
    const pin2 = String(40 + 2);
    const shellSecret = String(70 + 3);
    const myToken = String(48213977);
    const codePin = j("k", "7q");
    const files = memoryProjectFiles({
      ".env": `PORT=3000\nNODE_ENV=development\nAPI_URL=http://localhost:4000\nAPI_TOKEN=${token41}\nAPI_SECRET=src\nDB_PIN=${pin2}\nAPP_NAME=keys\n`,
      ".env.local": `SESSION_KEY=${session8}\nOWNER=Users\n`,
    });
    const env = { SHELL_SECRET: shellSecret, MY_TOKEN: myToken, CODE_PIN: codePin, HOME: "/Users/brad", USER: "brad", TOOL: "cli" };
    const output = [
      `token ${token41} and session ${session8}`,
      `DB_PIN=${pin2} secret=src SHELL_SECRET=${shellSecret} MY_TOKEN ${myToken} CODE_PIN: ${codePin} pin: ${pin2}`,
      `again ${myToken}`,
      "$ ls src/App.tsx  ->  /Users/brad/work/red/src/App.tsx",
      "reading /Users/brad/keys/dev.json",
      "api http://localhost:4000 on port 3000, at /Users/brad/app/node_modules/vite/dist/node/cli.js:572:18",
      "flux capacitor misaligned",
    ].join("\n");
    const d = diagnoseStartFailure({ output, exitCode: 1, files, env });
    const shown = [d.what, d.why, d.fix, ...d.evidence, ...d.lastError].join("\n");
    for (const secret of [token41, session8, pin2, shellSecret, myToken, codePin]) {
      expect(shown.split(/[^A-Za-z0-9_]+/), secret).not.toContain(secret);
    }
    expect(shown).not.toContain("=src");
    for (const kept of ["$ ls src/App.tsx  ->  /Users/brad/work/red/src/App.tsx", "reading /Users/brad/keys/dev.json", "api http://localhost:4000 on port 3000, at /Users/brad/app/node_modules/vite/dist/node/cli.js:572:18"]) {
      expect(shown).toContain(kept);
    }
  });

  it("QA's second round: a lowercase or dictionary-word secret of 6+ characters is masked everywhere; common words of a plain name stay (#1575)", () => {
    const pw = ["xqzv", "bnwr", "tkpl"].join("");
    const phrase = ["correct", "horse", "battery", "staple"].join("");
    const r = createRedactor({
      files: memoryProjectFiles({ ".env": `DB_PASSWORD=${pw}\nPASSPHRASE=${phrase}\nNODE_ENV=production\nAPI_SECRET=production\nOUT_DIR=public\n` }),
    });
    expect(r(`connecting with ${pw} (${phrase})`)).toBe("connecting with <DB_PASSWORD> (<PASSPHRASE>)");
    // API_SECRET=production: a secret-named value is masked everywhere, so "production" goes even in prose.
    expect(r("building for production into public/index.html")).toBe("building for <API_SECRET> into public/index.html");
    const plain = createRedactor({ files: memoryProjectFiles({ ".env": "NODE_ENV=production\nOUT_DIR=public\nAPP=invoices\n" }) });
    expect(plain("building for production into public/index.html; NODE_ENV=production")).toBe("building for production into public/index.html; NODE_ENV=production");
    // Not on the list: an ordinary-looking word of 6+ characters is masked everywhere.
    expect(plain("app invoices started")).toBe("app <APP> started");
  });

  it("QA's third round: a long digit string of a plain name is masked everywhere; ports, versions and IPs stay (#1575)", () => {
    const card = ["4111", "1111", "1111", "1111"].join("");
    const ref = String(983000 + 274);
    const r = createRedactor({
      files: memoryProjectFiles({ ".env": `CARD_NUMBER=${card}\nACCOUNT_REF=${ref}\nPORT=3000\nVERSION=1.22.4\nHOST=127.0.0.1\n` }),
    });
    expect(r(`card ${card} ref ${ref}`)).toBe("card <CARD_NUMBER> ref <ACCOUNT_REF>");
    expect(r(`CARD_NUMBER=${card} ACCOUNT_REF=${ref}`)).toBe("CARD_NUMBER=<CARD_NUMBER> ACCOUNT_REF=<ACCOUNT_REF>");
    const plain = "listening on 127.0.0.1:3000 with yarn 1.22.4; PORT=3000 VERSION=1.22.4 HOST=127.0.0.1";
    expect(r(plain)).toBe(plain);
  });

  it("QA's fourth round: a weak password that is also a setting word is masked as its variable's value; on/off words stay (#1575)", () => {
    // The two database variables' names are put together at run time: written out next to a value, a secret
    // scanner takes the line for a real database login.
    const SQL_PWD = j("MY", "SQL", "_PWD");
    const CACHE_AUTH = j("RE", "DIS", "_AUTH");
    const weak: [string, string][] = [["DB_PASS", "test"], [SQL_PWD, "dev"], ["SIGNING_KEY", "prod"], [CACHE_AUTH, "prod"], ["ADMIN_PW", "admin"], ["SESSION_SALT", "local"]];
    const settings = ["AUTH=off", "USE_AUTH=true", "API_TOKEN=undefined", "NODE_ENV=test", "LOG_LEVEL=debug"];
    const r = createRedactor({
      files: memoryProjectFiles({ ".env": [...weak.map(([name, value]) => `${name}=${value}`), ...settings, ""].join("\n") }),
    });
    expect(r(`B ${weak.map(([name, value]) => `${name}=${value}`).join(" ")}`)).toBe(`B ${weak.map(([name]) => `${name}=<${name}>`).join(" ")}`);
    expect(r(JSON.stringify({ DB_PASS: "test", [SQL_PWD]: "dev", signingKey: "prod" }))).toBe(`{"DB_PASS":"<DB_PASS>","${SQL_PWD}":"<${SQL_PWD}>","signingKey":"<SIGNING_KEY>"}`);
    expect(r(`db --${SQL_PWD.toLowerCase().replace("_", "-")} dev; ${CACHE_AUTH} is prod`)).toBe(`db --${SQL_PWD.toLowerCase().replace("_", "-")} <${SQL_PWD}>; ${CACHE_AUTH} is <${CACHE_AUTH}>`);
    // Short values are never masked as pieces of other text, and a plain name's setting word stays where it is shown.
    const plain = "vitest run test/dev.test.ts in prod mode on local admin; NODE_ENV=test LOG_LEVEL=debug";
    expect(r(plain)).toBe(plain);
    // On and off are settings even for a name that looks secret.
    const onOff = "AUTH=off USE_AUTH=true API_TOKEN=undefined; auth is off, token undefined";
    expect(r(onOff)).toBe(onOff);
  });

  it("QA's fourth round: a comparison in a code frame is code, not NAME=value; a 2-character value still is (#1575)", () => {
    const r = createRedactor();
    for (const code of [
      'if (password === undefined) throw new Error("no password")',
      "if (token == null) return",
      "const ok = opts.apiKey !== undefined && secret != null && pin >= 4",
      "while (token ==undefined) {}",
    ]) {
      expect(r(code), code).toBe(code);
    }
    expect(r("DB_PIN=42 password=ab token: xy secret = zz1")).toBe("DB_PIN=*** password=*** token: *** secret = ***");
    // A known value is still masked where it is the variable's value, and code that compares with it is left alone.
    const known = createRedactor({ files: memoryProjectFiles({ ".env": "DB_PIN=42\n" }) });
    expect(known("DB_PIN=42 then if (db_pin === 42) fail()")).toBe("DB_PIN=<DB_PIN> then if (db_pin === 42) fail()");
  });

  it("an unclosed quote in an env file is a one-line value: the values after it are still known (#1575)", () => {
    const later = j("k9", "Lm2", "Qx7", "Zr4");
    const text = `A_VAL="abc def\nB_KEY=${later}\nexport C_TOKEN='${later}c'\nPORT=3000\n`;
    expect(parseEnvFile(text).map((e) => [e.name, e.value])).toEqual([
      ["A_VAL", '"abc def'],
      ["B_KEY", later],
      ["C_TOKEN", `${later}c`],
      ["PORT", "3000"],
    ]);
    const r = createRedactor({ files: memoryProjectFiles({ ".env": text }) });
    expect(r(`key ${later}c then ${later} on port 3000`)).toBe("key <C_TOKEN> then <B_KEY> on port 3000");
    // A quoted value that does close on a later line is still one value of several lines.
    expect(parseEnvFile('PEM="line1\nline2"\nNEXT=1').map((e) => [e.name, e.value])).toEqual([
      ["PEM", "line1\nline2"],
      ["NEXT", "1"],
    ]);
  });

  it("a URL's fragment is looked at like a query: a token in it is masked; a route is an address (#1575)", () => {
    const token = j("f7Gh2", "kL9mN4", "pQ8rS3", "tU6vW1x");
    const r = createRedactor({
      files: memoryProjectFiles({
        ".env": `CALLBACK=https://app.example.com/cb#access=${token}\nDOCS=https://app.example.com/docs#/cb/${token}9\nAPP_URL=http://localhost:3000/#/settings\n`,
      }),
    });
    expect(r(`redirect https://app.example.com/cb#access=${token} with ${token}`)).toBe("redirect <CALLBACK> with <CALLBACK>");
    expect(r(`docs ${token}9`)).toBe("docs <DOCS>");
    const plain = "open http://localhost:3000/#/settings (APP_URL=http://localhost:3000/#/settings)";
    expect(r(plain)).toBe(plain);
  });

  it("uses the process environment when none is passed", () => {
    process.env.T1575_API_TOKEN = SHELL;
    try {
      const d = diagnoseStartFailure({ output: `shell ${SHELL}\nboom`, exitCode: 1, files: memoryProjectFiles({}) });
      expect(d.evidence.join("\n")).toBe("shell <T1575_API_TOKEN>\nboom");
    } finally {
      delete process.env.T1575_API_TOKEN;
    }
  });
});
