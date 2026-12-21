const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');

function load(path, imports) {
  const fileName = `features/storefront/${path}`;
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  });
  assert.deepEqual(diagnostics.map(d => d.code), []);
  const out = {};
  Function('exports', 'require', 'console', outputText)(out, id => imports[id] || {}, { error() {} });
  return out;
}
const failure = new Error('internal diagnostic');
const row = (id, room) => ({ id, title: `Show ${id}`, showAt: null, room });
const hall = { id: 'a', name: 'North Hall', city: 'Austin' };
async function directory(response) {
  const Event = { findMany: async () => {
    if (response instanceof Error) throw response;
    return response;
  } };
  const content = load('lib/content.ts', {
    '@/features/keystone/context': { keystoneContext: { sudo: () => ({ query: { Event } }) } },
  });
  const { EventsHome } = load('screens/EventsHome.tsx', {
    'react/jsx-runtime': require('react/jsx-runtime'), 'next/link': { default: 'a' },
    '../lib/content': content, '../lib/format': { ages: () => '' }, '../components/Photo': { Photo: 'img' },
  });
  const data = await content.listedShows();
  const body = JSON.stringify(EventsHome(data));
  return { ...data, body };
}

test('rejected directory lookup keeps the Rooms destination with a native retry', async () => {
  const { body } = await directory(failure);
  assert.match(body, /"id":"rooms"/);
  assert.match(body, /unavailable/i);
  assert.match(body, /"action":"\/#rooms"/);
  assert.match(body, /Try again/);
});
test('unread directory is not a verified empty listing', async () => {
  const { body } = await directory(failure);
  assert.doesNotMatch(body, /No shows are listed|internal diagnostic|upcoming shows listed/);
  assert.match(body, /"method":"get"/);
});
test('missing result envelope also offers retry', async () => {
  assert.match((await directory(null)).body, /Try again/);
});
test('successful empty read keeps the existing empty state', async () => {
  const { body } = await directory([]);
  assert.match(body, /No shows are listed/);
  assert.doesNotMatch(body, /Try again/);
});
test('a listed show without a room is not a failed directory read', async () => {
  const { body } = await directory([row('one', null)]);
  assert.match(body, /Show one/);
  assert.doesNotMatch(body, /Try again/);
});
test('successful retry restores a single room and its count', async () => {
  await directory(failure);
  const { body } = await directory([row('one', hall)]);
  assert.match(body, /North Hall/);
  assert.match(body, /1 upcoming show/);
  assert.doesNotMatch(body, /Try again/);
});
test('multiple rooms retain verified grouping and counts', async () => {
  const { rooms, body } = await directory([row('one', { id: 'b', name: 'South' }), row('two', hall), row('three', hall)]);
  assert.deepEqual(rooms.map(v => [v.id, v.shows]), [['a', 2], ['b', 1]]);
  assert.match(body, /2 upcoming shows/);
  assert.doesNotMatch(body, /Try again/);
});
