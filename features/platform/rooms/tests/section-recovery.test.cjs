// node --test features/platform/rooms/tests/section-recovery.test.cjs
// Run the Rooms client and section resolvers against the tracked SDL, without HTTP or a database.
const a = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { test, afterEach } = require('node:test');
const { require: loadTS } = require('tsx/cjs/api');
const { buildSchema, graphql } = require('graphql');
const fx = require('./section-fixture.cjs');
const store = loadTS('../lib/chart-store.ts', __filename);
const { readSectionHold } = loadTS('../lib/section-command.ts', __filename);
const { editDraftSection, appendDraftSeats, draftSectionOutcome, fenceDraftSection } =
  loadTS('../../../keystone/mutations/sectionWrites.ts', __filename);
const schema = buildSchema(fs.readFileSync(path.resolve(__dirname, '../../../../schema.graphql'), 'utf8'));
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const SENDS = ['editDraftSection', 'appendDraftSeats'];

function world() {
  const db = fx.fixture();
  const w = { db, calls: [], holds: [], stored: null, others: [], fault: null, mangle: null, late: null, refuseClaim: false, afterCall: null };
  const section = (s) => ({ ...s, updatedAt: s.updatedAt.toISOString(), seat_chartSection: s.seats });
  const root = {
    authenticatedItem: () => ({ __typename: 'User', id: 'mgr', role: db.role }),
    seatingChart: ({ where }) => {
      const s = where.id === 'chart' ? db.live : db.source;
      return { id: where.id, name: 'Seated', version: where.id === 'chart' ? 2 : 1, status: s.chart.status, room: { id: 'room', name: 'Hall', capacity: 1000 }, chartSection_chart: [section(s), ...(where.id === 'chart' ? w.others : [])] };
    },
  };
  for (const [name, op] of Object.entries({ editDraftSection, appendDraftSeats, draftSectionOutcome, fenceDraftSection })) {
    root[name] = async (args, context) => {
      const result = await op(null, args, context);
      return w.mangle ? w.mangle(structuredClone(result)) : result;
    };
  }
  const run = async ({ query, variables }) => JSON.parse(JSON.stringify(await graphql({ schema, source: query, variableValues: variables, rootValue: root, contextValue: db.context })));
  globalThis.fetch = async (url, init) => {
    a.equal(url, '/api/graphql');
    const request = JSON.parse(init.body);
    const name = [...SENDS, 'draftSectionOutcome', 'fenceDraftSection'].find((n) => request.query.includes(`${n}(`)) || 'read';
    w.calls.push({ name, ...request });
    if (SENDS.includes(name)) a.equal(readSectionHold(w.stored, 'room').intent, request.variables.intent, 'the exact request is stored before it is sent');
    if (name !== 'read' && w.fault === 'before') { w.fault = null; w.late = request; throw new Error('connection lost'); }
    const body = await run(request);
    if (name !== 'read' && w.fault === 'after') { w.fault = null; throw new Error('connection lost'); }
    if (name !== 'read') await w.afterCall?.(name);
    return { ok: true, json: async () => body };
  };
  w.run = run;
  w.claim = (hold) => {
    if (w.refuseClaim) throw new store.Refused('no storage');
    w.stored = hold; w.holds.push(hold);
    return () => w.stored === hold;
  };
  w.held = () => { const hold = w.stored; return () => w.stored === hold; };
  w.command = () => readSectionHold(w.stored, 'room');
  w.sent = () => w.calls.filter((c) => SENDS.includes(c.name));
  w.add = async (count, progress = () => {}) => store.addSeats(await store.loadChart('chart'), 'sec', Array.from({ length: count }, (_, i) => fx.seat(i + 1)), progress, w.claim);
  w.rename = async (name = 'South') => store.editSection(await store.loadChart('chart'), 'sec', { name, capacity: 0 }, w.claim);
  return w;
}
const unconfirmed = (e) => e instanceof store.Unconfirmed;

test('an edit sends one exact stored command', async () => {
  const w = world();
  const saved = await w.rename();
  a.equal(saved.sections[0].name, 'South');
  const [sent] = w.sent();
  a.equal(w.sent().length, 1);
  a.match(sent.variables.intent, /^section-v1:/);
  a.deepEqual(sent.variables.edit, { name: 'South' });
  a.equal('batch' in sent.variables, false);
});

test('each batch has its own intent and starts from the confirmed revision', async () => {
  const w = world();
  const progress = [];
  const saved = await w.add(150, (c) => progress.push(c));
  const [first, second] = w.sent();
  a.equal(w.sent().length, 2);
  a.deepEqual([first, second].map((c) => c.variables.batch.seats.length), [100, 50]);
  a.notEqual(first.variables.intent, second.variables.intent);
  a.equal(second.variables.review.revision, progress[0].sections[0].revision);
  a.deepEqual(first.variables.batch.seats[0], { row: 'A', number: '1', label: 'North A-1', x: 1, y: 0, accessible: true, companion: false, obstructed: false, status: 'sellable' });
  a.equal(saved.sections[0].seats.length, 150);
  a.equal(new Set(w.holds).size, 2);
});

test('a copy batch carries the full source review', async () => {
  const w = world();
  w.db.source = { id: 'src', chart: { id: 'old', status: 'published', room: { id: 'room', capacity: 1000 } }, name: 'North', kind: 'reserved', sort: 0, capacity: 3, updatedAt: new Date('2098-01-01T00:00:00.000Z'), seats: [1, 2, 3].map((i) => ({ ...fx.seat(i), label: `Legacy ${i}`, id: `old${i}` })) };
  const saved = await store.copySections(await store.loadChart('old'), await store.loadChart('chart'), ['src'], () => {}, w.claim);
  a.deepEqual(saved.sections[0].seats.map((s) => s.label), ['Legacy 1', 'Legacy 2', 'Legacy 3']);
  a.deepEqual(w.sent()[0].variables.batch.source, { managerId: 'mgr', roomId: 'room', chartId: 'old', sectionId: 'src', revision: '2098-01-01T00:00:00.000Z', name: 'North', kind: 'reserved', capacity: 3, sort: 0 });
});

for (const kind of ['edit', 'batch']) {
  const act = (w) => kind === 'edit' ? w.rename() : w.add(150);

  test(`${kind}: a lost reply is settled by lookup alone, without sending again`, async () => {
    const w = world();
    w.fault = 'after';
    await a.rejects(act(w), unconfirmed);
    const found = await store.sectionOutcome(w.command(), w.held());
    a.deepEqual([found.state, found.exact, found.rest], ['COMMITTED', true, true]);
    a.equal(w.sent().length, 1, 'no resend and no next batch');
    a.equal(w.calls.some((c) => c.name === 'fenceDraftSection'), false, 'never withdraws on its own');
  });

  test(`${kind}: absence proves nothing, and an explicit withdrawal stops a late arrival`, async () => {
    const w = world();
    w.fault = 'before';
    await a.rejects(act(w), unconfirmed);
    a.equal((await store.sectionOutcome(w.command(), w.held())).state, 'UNKNOWN');
    a.equal((await store.withdrawSection(w.command(), w.held())).state, 'FENCED');
    const before = structuredClone(w.db.live.seats);
    const late = await w.run(w.late);
    a.equal(Object.values(late.data)[0].outcome, 'FENCED');
    a.deepEqual([w.db.live.name, w.db.live.seats], ['North', before]);
    a.equal(w.sent().length, 1);
  });

  test(`${kind}: a withdrawal after the write reports it as saved`, async () => {
    const w = world();
    w.fault = 'after';
    await a.rejects(act(w), unconfirmed);
    const result = await store.withdrawSection(w.command(), w.held());
    a.deepEqual([result.state, result.exact], ['COMMITTED', true]);
  });

  test(`${kind}: a lost withdrawal reply is settled by lookup`, async () => {
    const w = world();
    w.fault = 'before';
    await a.rejects(act(w), unconfirmed);
    w.fault = 'after';
    await a.rejects(store.withdrawSection(w.command(), w.held()), /connection lost/);
    a.equal((await store.sectionOutcome(w.command(), w.held())).state, 'FENCED');
  });

  test(`${kind}: any altered receipt stays unresolved`, async () => {
    const w = world();
    w.fault = 'after';
    await a.rejects(act(w), unconfirmed);
    const good = w.command();
    a.equal((await store.sectionOutcome(good, w.held())).state, 'COMMITTED', 'the unaltered receipt settles it');
    const spoil = {
      outcome: 'SAVED', intent: 'section-v1:12345678-1234-4123-8234-000000000009', operation: 'draftSectionOutcome', managerId: 'other', roomId: 'other', chartId: 'other', sectionId: 'other',
      previousRevision: '2099-01-01T00:00:00.000Z', fingerprint: '0'.repeat(64), revision: good.review.revision, ids: ['s1', 's1'],
    };
    for (const [field, value] of Object.entries(spoil)) {
      w.mangle = (r) => ({ ...r, [field]: value });
      a.equal((await store.sectionOutcome(good, w.held())).state, 'UNKNOWN', field);
      w.mangle = (r) => { delete r[field]; return r; };
      a.equal((await store.sectionOutcome(good, w.held())).state, 'UNKNOWN', `missing ${field}`);
    }
    w.mangle = (r) => ({ ...r, extra: true });
    a.equal((await store.sectionOutcome(good, w.held())).state, 'UNKNOWN');
  });
}

test('reordered IDs settle the request but never count as the current seats', async () => {
  const w = world();
  w.mangle = (r) => ({ ...r, ids: [...r.ids].reverse() });
  await a.rejects(w.add(3), (e) => e instanceof store.Refused && Boolean(e.chart));
  a.equal(w.sent().length, 1);
});

test('a later change is shown as history, not as this request’s result', async () => {
  const w = world();
  w.fault = 'after';
  await a.rejects(w.add(150), unconfirmed);
  const s = w.db.live;
  s.seats.push({ ...fx.seat(101), id: 'competitor' });
  s.updatedAt = new Date(s.updatedAt.getTime() + 1);
  const result = await store.sectionOutcome(w.command(), w.held());
  a.deepEqual([result.state, result.exact], ['COMMITTED', false]);
});

test('a competitor’s exact next seat stops the second batch', async () => {
  const w = world();
  w.afterCall = () => {
    w.afterCall = null;
    const s = w.db.live;
    s.seats.push({ ...fx.seat(101), id: 'competitor' });
    s.updatedAt = new Date(s.updatedAt.getTime() + 1);
  };
  await a.rejects(w.add(150), (e) => e instanceof store.Refused && !(e instanceof store.Withdrawn));
  a.equal(w.sent().length, 1);
});

test('a changed neighbouring section is reported and stops the next batch', async () => {
  const w = world();
  const extra = { id: 'ga', name: 'Floor', kind: 'ga', capacity: 5, sort: 1, updatedAt: '2098-01-01T00:00:00.000Z', seat_chartSection: [] };
  w.afterCall = () => { w.others = [extra]; };
  await a.rejects(w.add(150), store.Refused);
  a.equal(w.sent().length, 1);
  a.equal((await store.sectionOutcome(w.command(), w.held())).rest, false);
});

test('a changed or missing hold settles nothing', async () => {
  const w = world();
  w.fault = 'after';
  await a.rejects(w.rename(), unconfirmed);
  const command = w.command(), held = w.held();
  for (const now of ['another change', null]) {
    w.stored = now;
    a.equal((await store.sectionOutcome(command, held)).state, 'UNKNOWN');
  }
});

test('nothing is sent when the request can’t be stored', async () => {
  const w = world();
  w.refuseClaim = true;
  await a.rejects(w.rename(), store.Refused);
  await a.rejects(w.add(3), store.Refused);
  a.equal(w.sent().length, 0);
});

test('a lost role leaves the request unresolved', async () => {
  const w = world();
  w.fault = 'after';
  await a.rejects(w.rename(), unconfirmed);
  w.db.role = { canManageRooms: false, canAccessDashboard: true };
  await a.rejects(store.sectionOutcome(w.command(), w.held()));
  await a.rejects(store.withdrawSection(w.command(), w.held()));
});

test('only an exact v1 record can be looked up or withdrawn', async () => {
  const w = world();
  await w.add(3);
  const record = JSON.parse(w.stored);
  a.ok(readSectionHold(w.stored, 'room'));
  a.equal(readSectionHold(w.stored, 'another room'), null);
  const uuid = record.intent.slice('section-v1:'.length);
  for (const bad of [undefined, '', uuid, 'reservation:1', JSON.stringify({ ...record, v: 2 }), JSON.stringify({ ...record, intent: uuid }), JSON.stringify({ ...record, edit: null }),
    JSON.stringify({ ...record, edit: { name: 'South' } }), JSON.stringify({ ...record, extra: 1 }), JSON.stringify({ ...record, batch: { seats: [] } }), JSON.stringify({ ...record, batch: { ...record.batch, source: null } })]) a.equal(readSectionHold(bad, 'room'), null, String(bad).slice(0, 60));
});
