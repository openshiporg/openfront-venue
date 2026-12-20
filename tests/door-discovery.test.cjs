const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { buildSchema, graphql } = require('graphql');

test('door discovery includes active shows past an archive of thirty', async () => {
  const page = readFileSync('features/platform/door/screens/DoorPage.tsx', 'utf8');
  const source = page.match(/await gql\(`([^`]+)`/s)?.[1];
  assert.ok(source, 'Missing door list query');
  const schema = buildSchema(readFileSync('schema.graphql', 'utf8'));
  const now = '2026-12-16T01:00:00.000Z';
  const show = (id, status, showAt) => ({
    id, title: id, status, showAt, room: { timezone: 'America/New_York' },
  });
  const rows = [
    ...Array.from({ length: 30 }, (_, i) =>
      show('archive-' + i, 'completed', new Date(Date.UTC(2026, 10, i + 1)).toISOString())),
    show('late', 'in_progress', '2026-12-16T00:00:00.000Z'),
    show('tonight', 'doors', '2026-12-16T02:00:00.000Z'),
    show('boundary', 'sold_out', now),
    show('next', 'on_sale', '2026-12-17T01:00:00.000Z'),
    show('undated', 'on_sale', null),
    show('hidden', 'cancelled', now),
  ];
  // Execute the page's GraphQL selection with the checked-in schema and offline rows.
  const result = await graphql({
    schema, source, variableValues: { now },
    rootValue: {
      events({ where, take, orderBy }) {
        assert.ok(Number.isInteger(take) && take > 0 && take <= 30);
        const { lt, gte, equals } = where.showAt || {};
        const direction = orderBy[0].showAt === 'desc' ? -1 : 1;
        return rows.filter(r => where.status.in.includes(r.status)
          && (equals !== null || r.showAt === null)
          && (!lt || (r.showAt && r.showAt < lt)) && (!gte || (r.showAt && r.showAt >= gte)))
          .sort((a, b) => direction * String(a.showAt).localeCompare(String(b.showAt)))
          .slice(0, take);
      },
    },
  });
  assert.equal(result.errors, undefined, result.errors?.map(e => e.message).join('\n'));
  const events = Object.values(result.data).flat();
  const ids = events.map(e => e.id);
  for (const id of ['tonight', 'late', 'boundary', 'next', 'archive-29', 'undated']) {
    assert.ok(ids.includes(id), 'Missing ' + id);
  }
  assert.equal(ids.includes('hidden'), false);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(events.find(e => e.id === 'tonight').room.timezone, 'America/New_York');
});

const ts = require('typescript');
const source = readFileSync('features/platform/door/screens/DoorPage.tsx', 'utf8');
const schema = buildSchema(readFileSync('schema.graphql', 'utf8'));
function load(code, modules) {
  const { outputText, diagnostics } = ts.transpileModule(code, {
    fileName: 'page.tsx', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  assert.deepEqual(diagnostics, []);
  const exports = {};
  Function('exports', 'require', outputText)(exports, name => {
    if (name === 'react/jsx-runtime') return require(name);
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  return exports;
}
const missing = new Error('not found');
const unavailable = new Error('read failed');
const show = id => ({ id, title: id, status: 'doors', showAt: '2026-12-01T03:00:00.000Z', room: { timezone: 'Asia/Tokyo' } });
const format = load(readFileSync('features/platform/lib/format.ts', 'utf8'), {});
async function render(event, calls, active = [show('active')]) {
  const { parse, validate } = require('graphql');
  const { DoorPage } = load(source, {
    'next/navigation': { notFound() { throw missing; } },
    '../../lib/guard': { requireAnyPermission: async p => { assert.equal(p, 'canScanTickets'); calls.push('auth'); } },
    '../../lib/gql': { gql: async (query, vars) => {
      assert.deepEqual(validate(schema, parse(query)), []);
      if (query.includes('DoorEvents')) {
        calls.push('list');
        assert.ok(Number.isFinite(Date.parse(vars.now)));
        return { active, upcoming: [], recent: [], undated: [] };
      }
      if (query.includes('events(where:') && !vars) {
        calls.push('list');
        return { events: active };
      }
      if (query.includes('events(where:')) {
        calls.push('lookup:' + vars.id);
        if (vars.id === 'outside') assert.match(query, /room { timezone }/);
        if (vars.id === 'down') throw unavailable;
        return { events: vars.id === 'outside' ? [show('outside')] : [] };
      }
      calls.push('detail:' + vars.id);
      return { admittedScans: [], scans: [{ id: 'scan', result: 'admitted', source: 'own', at: show('sample').showAt }], admitted: 0, total: 0 };
    } },
    '../../lib/format': format,
    '../../operations/lib/today': load(readFileSync('features/platform/operations/lib/today.ts', 'utf8'), {}),
    '../../components/ui-bits': { Page: 'page', Rows: 'rows', Row: 'row', Stat: 'stat' },
    '../components/ScanConsole': { ScanConsole: 'scanner' },
  });
  return DoorPage({ searchParams: Promise.resolve({ event }) });
}
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.props ? [node, ...elements(node.props.children)] : [];
}
test('active default and direct selection query only the correct detail, reset scanner and use local time', async () => {
  for (const event of [undefined, 'outside']) {
    const calls = [];
    const page = await render(event, calls);
    const id = event || 'active';
    assert.deepEqual(calls, ['auth', 'list', ...(event ? ['lookup:outside'] : []), 'detail:' + id]);
    const nodes = elements(page);
    const scanner = nodes.find(e => e.type === 'scanner');
    assert.equal(scanner.props.eventId, id);
    assert.equal(scanner.key, id);
    const expected = format.when(show(id).showAt, 'Asia/Tokyo');
    assert.ok(nodes.some(e => e.type === 'span' && e.props.children.includes(expected)));
  }
});
test('invalid selection and lookup failures cannot open another door', async () => {
  for (const event of ['', ['a', 'b'], 'missing', 'down']) {
    const calls = [];
    await assert.rejects(render(event, calls), e => e === (event === 'down' ? unavailable : missing));
    assert.equal(calls[0], 'auth');
    assert.ok(!calls.some(x => x.startsWith('detail:')));
  }
});
for (const mixed of [false, true]) {
  test('invalid timezone falls back for ' + (mixed ? 'mixed events' : 'one named event'), async () => {
    const invalid = id => ({ ...show(id), room: { timezone: 'US/Pacfic' } });
    const rows = mixed ? [invalid('only'), show('local'), invalid('other')] : [invalid('only')];
    const nodes = elements(await render('only', [], rows));
    const fallback = format.when(rows[0].showAt);
    assert.equal(nodes.find(e => e.type === 'scanner').props.eventId, 'only');
    assert.ok(nodes.some(e => e.type === 'span' && e.props.children.includes(fallback)));
    assert.equal(nodes.find(e => e.key === 'scan').props.right, fallback);
    if (mixed) {
      assert.equal(nodes.find(e => e.key === 'other').props.meta, fallback);
      assert.equal(nodes.find(e => e.key === 'local').props.meta, format.when(rows[0].showAt, 'Asia/Tokyo'));
    }
  });
}
