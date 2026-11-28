import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envStatus, formatEnvValue, importEnv, parseEnv, writeEnv } from './env.js';
import { fakeCredentialUrl, fakeSecret } from '../../test-secrets.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inspa-env-')));
  dirs.push(dir);
  return dir;
}

function project(files: Record<string, string> = {}): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

function gitProject(files: Record<string, string> = {}): string {
  const dir = project(files);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const read = (dir: string, name = '.env.local'): string => fs.readFileSync(path.join(dir, name), 'utf8');

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('parseEnv', () => {
  const table: [name: string, text: string, values: Record<string, string>][] = [
    ['bare value', 'A=1', { A: '1' }],
    ['spaces around =', 'A = one two  ', { A: 'one two' }],
    ['empty value', 'A=\nB=2', { A: '', B: '2' }],
    ['double quotes', 'A="one two"', { A: 'one two' }],
    ['single quotes', "A='one two'", { A: 'one two' }],
    ['backticks', 'A=`it\'s "x"`', { A: 'it\'s "x"' }],
    ['# inside quotes is kept', 'A="a # b" # note', { A: 'a # b' }],
    ['# after a bare value starts a comment', 'A=abc # note', { A: 'abc' }],
    ['double quotes turn \\n into a line break', 'A="a\\nb"', { A: 'a\nb' }],
    ['single quotes keep \\n as written', "A='a\\nb'", { A: 'a\\nb' }],
    ['export KEY=', 'export A=1\nexport   B="2"', { A: '1', B: '2' }],
    ['multi-line double quotes', 'A="line1\nline2\nline3"\nB=2', { A: 'line1\nline2\nline3', B: '2' }],
    ['multi-line single quotes', "KEY='-----BEGIN-----\nabc\n-----END-----'\nB=2", {
      KEY: '-----BEGIN-----\nabc\n-----END-----',
      B: '2',
    }],
    ['CRLF', 'A=1\r\nB="two"\r\n# c\r\nC=3\r\n', { A: '1', B: 'two', C: '3' }],
    ['CRLF inside a multi-line value', 'A="x\r\ny"\r\nB=2\r\n', { A: 'x\ny', B: '2' }],
    ['duplicate keys: the last one wins', 'A=1\nB=2\nA=3', { A: '3', B: '2' }],
    ['comments and blank lines', '# top\n\n  # indented\nA=1\n', { A: '1' }],
    ['KEY: value', 'A: 1', { A: '1' }],
    ['byte order mark', '﻿A=1', { A: '1' }],
    ['unclosed quote stays on its line', 'A="abc\nB=2', { A: '"abc', B: '2' }],
    ['= inside the value', `URL=${fakeCredentialUrl('postgres', 'u', 'p', 'h/db?x=1')}`, { URL: fakeCredentialUrl('postgres', 'u', 'p', 'h/db?x=1') }],
  ];
  it.each(table)('%s', (_name, text, values) => {
    expect({ ...parseEnv(text).values }).toEqual(values);
  });

  it('reports duplicates, export, comments and line ranges', () => {
    const parsed = parseEnv('# The API key\n# from the dashboard\nexport A=1 # test key\n\n# ----\n# OLD=1\nB="x\ny"\nA=2\n');
    expect(parsed.duplicates).toEqual(['A']);
    expect(parsed.entries.map((e) => [e.key, e.exported, e.startLine, e.endLine])).toEqual([
      ['A', true, 2, 2],
      ['B', false, 6, 7],
      ['A', false, 8, 8],
    ]);
    expect(parsed.entries[0].comment).toBe('The API key\nfrom the dashboard\ntest key');
    expect(parsed.entries[1].comment).toBeNull();
  });
});

describe('formatEnvValue', () => {
  const values = [
    'plain',
    fakeSecret('stripe-live', 'abc123'),
    'postgres://user:pa$$@host:5432/db?ssl=true',
    'two words',
    'has # hash',
    "it's",
    'say "hi"',
    'it\'s "both"',
    ' padded ',
    'back\\slash',
    'trailing\\',
    'literal \\n stays',
    'line1\nline2',
    'line1\r\nline2',
    '-----BEGIN KEY-----\nab"cd\n-----END KEY-----',
    'multi\nwith \\n literal',
    '{"json":"value","n":1}',
  ];
  it.each(values)('round-trips %j', (value) => {
    const formatted = formatEnvValue(value);
    expect(formatted).not.toBeNull();
    expect(parseEnv(`# c\nBEFORE=1\nKEY=${formatted}\nAFTER='2'\n`).values).toMatchObject({
      BEFORE: '1',
      KEY: value,
      AFTER: '2',
    });
  });

  it('leaves simple values bare and quotes the rest', () => {
    expect(formatEnvValue('abc')).toBe('abc');
    expect(formatEnvValue('')).toBe('');
    expect(formatEnvValue('a b')).toBe("'a b'");
    expect(formatEnvValue("it's here")).toBe('"it\'s here"');
    expect(formatEnvValue('a\nb')).toBe('"a\\nb"');
  });

  it('gives up on a value no quoting can hold', () => {
    expect(formatEnvValue('a b\\')).toBeNull();
    expect(formatEnvValue('nul\0')).toBeNull();
    expect(formatEnvValue('all \' " ` three')).toBeNull();
  });
});

describe('envStatus', () => {
  it('is unknown, not missing, without an example file', () => {
    const dir = project({ '.env': 'A=1\n' });
    expect(envStatus(dir)).toEqual({ status: 'unknown', exampleFiles: [], keys: [], missing: [], envFiles: ['.env'] });
    expect(envStatus(path.join(dir, 'nope')).status).toBe('unknown');
  });

  it('reports each key with its comment, default and whether it is set', () => {
    const dir = project({
      '.env.example': '# Stripe secret key\nSTRIPE_KEY=\n\nPORT=3000 # dev port\nexport DB_URL=\nEMPTY_ONE=\n',
      '.env': 'DB_URL=postgres://real-secret-1\nEMPTY_ONE=\n',
      '.env.local': 'PORT=4000\nEXTRA=real-secret-2\n',
    });
    const status = envStatus(dir);
    expect(status.status).toBe('missing');
    expect(status.exampleFiles).toEqual(['.env.example']);
    expect(status.envFiles).toEqual(['.env', '.env.local']);
    expect(status.missing).toEqual(['STRIPE_KEY', 'EMPTY_ONE']);
    expect(status.keys).toEqual([
      { key: 'STRIPE_KEY', comment: 'Stripe secret key', hasDefault: false, set: false, setIn: null, from: '.env.example' },
      { key: 'PORT', comment: 'dev port', hasDefault: true, set: true, setIn: '.env.local', from: '.env.example' },
      { key: 'DB_URL', comment: null, hasDefault: false, set: true, setIn: '.env', from: '.env.example' },
      { key: 'EMPTY_ONE', comment: null, hasDefault: false, set: false, setIn: null, from: '.env.example' },
    ]);
  });

  it.each(['.env.example', '.env.sample', '.env.template', '.env.local.example'])('reads %s', (name) => {
    const dir = project({ [name]: 'A=\n', '.env.local': 'A=x\n' });
    const status = envStatus(dir);
    expect(status.exampleFiles).toEqual([name]);
    expect(status.status).toBe('ready');
  });

  it('merges several example files', () => {
    const dir = project({ '.env.example': 'A=\nB=\n', '.env.local.example': '# local only\nB=1\nC=\n' });
    const status = envStatus(dir);
    expect(status.keys.map((k) => [k.key, k.hasDefault, k.comment, k.from])).toEqual([
      ['A', false, null, '.env.example'],
      ['B', true, 'local only', '.env.example'],
      ['C', false, null, '.env.local.example'],
    ]);
  });

  it('never returns a value from a real env file', () => {
    const dir = project({
      '.env.example': 'A=\nB=\n',
      '.env': 'A=real-secret-1\n',
      '.env.local': 'B="real secret 2"\nC=real-secret-3\n',
    });
    const out = JSON.stringify(envStatus(dir));
    expect(out).not.toContain('real-secret');
    expect(out).not.toContain('real secret');
  });

  it('does not read an env file that links out of the project', () => {
    const outside = project({ secrets: 'A=outside\n', example: 'LEAKED_NAME=\n' });
    const dir = project({ '.env.sample': 'A=\n' });
    fs.symlinkSync(path.join(outside, 'secrets'), path.join(dir, '.env'));
    fs.symlinkSync(path.join(outside, 'example'), path.join(dir, '.env.example'));
    const status = envStatus(dir);
    expect(status.exampleFiles).toEqual(['.env.sample']);
    expect(status.envFiles).toEqual([]);
    expect(status.missing).toEqual(['A']);
  });
});

describe('writeEnv', () => {
  it('creates .env.local with user-only permissions and no leftover temp file', () => {
    const dir = project();
    expect(writeEnv(dir, { A: 'one', B: 'two words' })).toEqual({
      ok: true,
      file: '.env.local',
      written: ['A', 'B'],
      skipped: [],
      rejected: [],
    });
    expect(read(dir)).toBe("A=one\nB='two words'\n");
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, '.env.local')).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(['.env.local']);
  });

  it('tightens the permissions of a file that was readable by others', () => {
    if (process.platform === 'win32') return;
    const dir = project({ '.env.local': 'A=1\n' });
    fs.chmodSync(path.join(dir, '.env.local'), 0o644);
    writeEnv(dir, { B: '2' });
    expect(fs.statSync(path.join(dir, '.env.local')).mode & 0o777).toBe(0o600);
  });

  it('keeps existing lines and comments, fills empty keys in place and appends new ones', () => {
    const dir = project({
      '.env.local': '# My keys\nexport A= # fill me\n\n# keep this\nB=old\nMULTI="x\ny"\nlast=1',
    });
    const result = writeEnv(dir, { A: 'new a', C: 'c', B: 'new b' });
    expect(result).toMatchObject({ ok: true, written: ['A', 'C'], skipped: ['B'] });
    expect(read(dir)).toBe(
      "# My keys\nexport A='new a' # fill me\n\n# keep this\nB=old\nMULTI=\"x\ny\"\nlast=1\nC=c\n",
    );
  });

  it('never replaces an existing value without overwrite', () => {
    const dir = project({ '.env.local': 'A=old\nMULTI="x\ny"\nZ=1\n' });
    expect(writeEnv(dir, { A: 'new', MULTI: 'm' })).toMatchObject({ ok: true, written: [], skipped: ['A', 'MULTI'] });
    expect(read(dir)).toBe('A=old\nMULTI="x\ny"\nZ=1\n');
    expect(writeEnv(dir, { A: 'new', MULTI: 'm' }, { overwrite: true })).toMatchObject({
      ok: true,
      written: ['A', 'MULTI'],
      skipped: [],
    });
    expect(read(dir)).toBe('A=new\nMULTI=m\nZ=1\n');
  });

  it('with duplicate keys, replaces the one that counts (the last)', () => {
    const dir = project({ '.env.local': 'A=1\nB=2\nA=3\n' });
    writeEnv(dir, { A: '9' }, { overwrite: true });
    expect(read(dir)).toBe('A=1\nB=2\nA=9\n');
  });

  it('keeps CRLF line ends', () => {
    const dir = project({ '.env.local': '# c\r\nA=1\r\n' });
    writeEnv(dir, { B: '2' });
    expect(read(dir)).toBe('# c\r\nA=1\r\nB=2\r\n');
  });

  it('quotes values that need it so they read back the same', () => {
    const dir = project();
    const values = { A: 'a b', B: 'x#y', C: "it's", D: 'line1\nline2', E: 'p@ss$word', F: 'say "hi"' };
    expect(writeEnv(dir, values)).toMatchObject({ ok: true, rejected: [] });
    expect({ ...parseEnv(read(dir)).values }).toEqual(values);
  });

  it('rejects bad key names and values it cannot hold, and writes the rest', () => {
    const dir = project();
    const result = writeEnv(dir, { 'BAD KEY': '1', 'X\nINJECTED': '1', '1ST': '1', NUL: 'a\0', OK: '1' });
    expect(result).toMatchObject({ ok: true, written: ['OK'], rejected: ['BAD KEY', 'X\nINJECTED', '1ST', 'NUL'] });
    expect(read(dir)).toBe('OK=1\n');
  });

  it('can fill in the example defaults for keys nothing sets', () => {
    const dir = project({ '.env.example': 'PORT=3000\nHOST=localhost\nKEY=\n', '.env': 'HOST=other\n' });
    expect(writeEnv(dir, {}, { defaults: true })).toMatchObject({ ok: true, written: ['PORT'] });
    expect(read(dir)).toBe('PORT=3000\n');
  });

  it('refuses to write through a symlink', () => {
    const outside = project({ target: 'A=1\n' });
    const dir = project();
    fs.symlinkSync(path.join(outside, 'target'), path.join(dir, '.env.local'));
    const result = writeEnv(dir, { B: 'secret-value' });
    expect(result).toMatchObject({ ok: false, reason: 'symlink' });
    expect(read(outside, 'target')).toBe('A=1\n');
    expect(fs.lstatSync(path.join(dir, '.env.local')).isSymbolicLink()).toBe(true);
  });

  it('refuses a dangling symlink too', () => {
    const outside = tempDir();
    const dir = project();
    fs.symlinkSync(path.join(outside, 'not-yet'), path.join(dir, '.env.local'));
    expect(writeEnv(dir, { B: '1' })).toMatchObject({ ok: false, reason: 'symlink' });
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it.each(['../.env.local', 'sub/.env', '/tmp/.env', '.env/../../x', 'notes.txt', '.env.example', '.env.local.sample', '.gitignore', ''])(
    'refuses the target %j',
    (file) => {
      const parent = tempDir();
      const dir = path.join(parent, 'app');
      fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
      expect(writeEnv(dir, { A: '1' }, { file })).toMatchObject({ ok: false, reason: 'bad-target' });
      expect(fs.readdirSync(parent)).toEqual(['app']);
      expect(fs.readdirSync(dir)).toEqual(['sub']);
      expect(fs.readdirSync(path.join(dir, 'sub'))).toEqual([]);
    },
  );

  it('accepts .env as a target, and refuses a folder that is not there', () => {
    const dir = project();
    expect(writeEnv(dir, { A: '1' }, { file: '.env' })).toMatchObject({ ok: true, file: '.env' });
    expect(writeEnv(path.join(dir, 'nope'), { A: '1' })).toMatchObject({ ok: false, reason: 'not-a-folder' });
  });

  it('in a git repo, refuses when the file is not ignored and offers the ignore line', () => {
    const dir = gitProject();
    const result = writeEnv(dir, { A: 'secret-value' });
    expect(result).toMatchObject({ ok: false, reason: 'not-ignored', ignoreLine: '.env.local' });
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(fs.existsSync(path.join(dir, '.env.local'))).toBe(false);
  });

  it('in a git repo, writes once the file is ignored', () => {
    const dir = gitProject({ '.gitignore': '.env*.local\n' });
    expect(writeEnv(dir, { A: '1' })).toMatchObject({ ok: true, written: ['A'] });
    expect(read(dir)).toBe('A=1\n');
    expect(writeEnv(dir, { A: '1' }, { file: '.env' })).toMatchObject({ ok: false, reason: 'not-ignored', ignoreLine: '.env' });
  });

  it('checks from a subfolder of the repo as well', () => {
    const dir = gitProject({ '.gitignore': '.env.local\n' });
    const app = path.join(dir, 'apps', 'web');
    fs.mkdirSync(app, { recursive: true });
    expect(writeEnv(app, { A: '1' })).toMatchObject({ ok: true });
    expect(writeEnv(app, { A: '1' }, { file: '.env' })).toMatchObject({ ok: false, reason: 'not-ignored' });
  });

  it('refuses a file git tracks, even when an ignore rule names it', () => {
    const dir = gitProject({ '.env.local': 'A=\n' });
    execFileSync('git', ['add', '-f', '.env.local'], { cwd: dir });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env.local\n');
    expect(writeEnv(dir, { A: 'secret-value' })).toMatchObject({ ok: false, reason: 'tracked' });
    expect(read(dir)).toBe('A=\n');
  });
});

describe('importEnv', () => {
  const STRIPE_KEY = fakeSecret('stripe-live', 'secret');
  const sent = `# from Sam\r\nexport STRIPE_KEY="${STRIPE_KEY}"\r\nDB_URL=postgres://secret-db\r\nAWS_TOKEN=secret-aws\r\nEMPTY=\r\nDB_URL=postgres://secret-db-2\r\n`;

  it('keeps only the keys the example names and lists the others', () => {
    const dir = project({ '.env.example': 'STRIPE_KEY=\nDB_URL=\nEMPTY=\nNOT_SENT=\n' });
    const result = importEnv(dir, sent);
    expect(result).toEqual({
      ok: true,
      file: '.env.local',
      set: ['STRIPE_KEY', 'DB_URL'],
      skipped: [],
      unknown: ['AWS_TOKEN'],
      empty: ['EMPTY'],
      rejected: [],
    });
    expect(read(dir)).toBe(`STRIPE_KEY=${STRIPE_KEY}\nDB_URL=postgres://secret-db-2\n`);
    expect(envStatus(dir).missing).toEqual(['EMPTY', 'NOT_SENT']);
  });

  it('writes a listed key once it is confirmed', () => {
    const dir = project({ '.env.example': 'STRIPE_KEY=\n' });
    importEnv(dir, sent);
    expect(importEnv(dir, sent, { include: ['AWS_TOKEN'] })).toMatchObject({
      ok: true,
      set: ['AWS_TOKEN'],
      skipped: ['STRIPE_KEY'],
      unknown: ['DB_URL', 'EMPTY'],
    });
    expect(read(dir)).toBe(`STRIPE_KEY=${STRIPE_KEY}\nAWS_TOKEN=secret-aws\n`);
  });

  it('keeps existing values unless told to overwrite', () => {
    const dir = project({ '.env.example': 'STRIPE_KEY=\n', '.env.local': 'STRIPE_KEY=mine\n' });
    expect(importEnv(dir, sent)).toMatchObject({ ok: true, set: [], skipped: ['STRIPE_KEY'] });
    expect(read(dir)).toBe('STRIPE_KEY=mine\n');
    expect(importEnv(dir, sent, { overwrite: true })).toMatchObject({ ok: true, set: ['STRIPE_KEY'] });
    expect(read(dir)).toBe(`STRIPE_KEY=${STRIPE_KEY}\n`);
  });

  it('without an example, writes nothing and lists every key', () => {
    const dir = project();
    expect(importEnv(dir, sent)).toMatchObject({ ok: true, set: [], unknown: ['STRIPE_KEY', 'DB_URL', 'AWS_TOKEN', 'EMPTY'] });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('passes on a refusal and never returns or logs a value', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const refused = gitProject({ '.env.example': 'STRIPE_KEY=\nDB_URL=\n' });
    const fine = project({ '.env.example': 'STRIPE_KEY=\nDB_URL=\n' });
    const results = [importEnv(refused, sent), importEnv(fine, sent), envStatus(fine), writeEnv(fine, { DB_URL: 'secret-3' })];
    const calls = [...logs, out, err].flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')));
    vi.restoreAllMocks();
    expect(results[0]).toMatchObject({ ok: false, reason: 'not-ignored', ignoreLine: '.env.local' });
    expect(fs.existsSync(path.join(refused, '.env.local'))).toBe(false);
    expect(JSON.stringify(results)).not.toMatch(/secret|sk_live/);
    expect(logs.flatMap((spy) => spy.mock.calls)).toEqual([]);
    expect(calls.join('\n')).not.toMatch(/secret|sk_live/);
  });

  it('refuses text that is too large', () => {
    const dir = project({ '.env.example': 'A=\n' });
    expect(importEnv(dir, `A=${'x'.repeat(1024 * 1024 + 1)}`)).toMatchObject({ ok: false, reason: 'too-large' });
  });
});
