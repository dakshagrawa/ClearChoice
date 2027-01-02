import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Execute the real method without importing or launching Playwright. All
// integration effects are instrumented synthetic boundaries.
const file = ts.createSourceFile('runtime.ts', readFileSync('e2e/packaged-runtime.ts', 'utf8'), ts.ScriptTarget.Latest, true);
const methods = file.statements.filter(ts.isClassDeclaration).flatMap(node => [...node.members])
  .filter(node => ts.isMethodDeclaration(node) && node.name.getText(file) === 'start');
expect(methods).toHaveLength(1);
const code = ts.transpile(`({${methods[0].getText(file)}}).start`, { target: ts.ScriptTarget.ES2022 });

function mockStart() {
  const events = [];
  let port = 38000;
  const start = runInNewContext(code, {
    mkdtemp: async () => { events.push('allocate'); return 'owned-synthetic-root'; },
    tmpdir: () => 'synthetic-tmp', join: (...parts) => parts.join('/'),
    execFileSync: () => { events.push('cert'); },
    readFile: async path => {
      if (!path.endsWith('/Preferences')) { events.push('read'); return 'synthetic'; }
      events.push('profile-read');
      return JSON.stringify({ extensions: { settings: { synthetic: { path: 'inert-extension', active_permissions: {}, granted_permissions: {} } } } });
    },
    writeFile: async () => { events.push('write'); },
    X509Certificate: class { publicKey = { export: () => 'synthetic' }; },
    createHash: () => ({ update: () => ({ digest: () => 'synthetic' }) }),
    createServer: () => ({ once() {}, listen(_, host, ready) { expect(host).toBe('127.0.0.1'); events.push('listen'); ready(); }, address: () => ({ port: ++port }) }),
  });
  const runtime = { servers: [], extension: 'inert-extension', launch: async install => { events.push(install ? 'install-once' : 'reopen'); },
    context: { close: async () => { events.push('close'); } }, page: { goto: async () => { events.push('navigate'); } } };
  return { start: (...args) => start.apply(runtime, args), events };
}

for (const [name, args] of [
  ['implicit legacy pregrant', []], ['explicit pregrant', [{ pregrant: true }]], ['missing option', [{}]],
  ['non-boolean option', [{ pregrant: 0 }]], ['unexpected option', [{ pregrant: false, unrelated: true }]],
]) test(`refuses ${name} before any startup effect`, async () => {
  const { start, events } = mockStart();
  const error = await start(...args).then(() => null, failure => failure);
  expect(events.length, `Effect trace: ${events.join('>')}`).toBe(0);
  expect(error?.message).toBe('Native QA requires explicit no-pregrant startup');
});

test('rejects an accessor without executing it', async () => {
  const { start, events } = mockStart();
  let reads = 0;
  const options = { get pregrant() { reads++; return false; } };
  const error = await start(options).then(() => null, failure => failure);
  expect(reads).toBe(0);
  expect(events).toEqual([]);
  expect(error?.message).toBe('Native QA requires explicit no-pregrant startup');
});

test('explicit no-host setup keeps the install-once and restart contract with no profile writes', async () => {
  const { start, events } = mockStart();
  await start({ pregrant: false });
  expect(events).toEqual(['allocate', 'cert', 'read', 'read', 'listen', 'read', 'listen', 'install-once', 'close', 'reopen', 'navigate']);
});
