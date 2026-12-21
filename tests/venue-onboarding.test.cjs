const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const onboarding = 'features/platform/onboarding';
const seed = JSON.parse(fs.readFileSync(onboarding + '/lib/seed.json', 'utf8'));
function load(file, imports = {}) {
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync('features/' + file + '.ts', 'utf8'), {
    reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  assert.deepEqual(diagnostics.map(d => d.code), []);
  const out = {};
  Function('exports', 'require', outputText)(out, id => {
    if (id === 'node:crypto') return require(id);
    assert.ok(Object.hasOwn(imports, id), id);
    return imports[id];
  });
  return out;
}
const { getSeedForTemplate } = load('platform/onboarding/utils/dataUtils', { '../config/templates': {} });
const records = load('platform/onboarding/utils/seedRecords');
const seedVenue = load('keystone/mutations/seedVenue', {
  '../../platform/store-settings/lib/store-logo': {},
  '../access': load('keystone/access'),
  '../lib/transaction': load('keystone/lib/transaction', { './audit': {}, '../utils/idempotency': {} }),
  '../lib/audit': load('keystone/lib/audit'),
  '../lib/settlement': load('keystone/lib/settlement'),
  '../lib/guest-proof': { digest: String, opaqueToken: () => 'token', humanCode: String, canonicalDigest: String },
  './operators': { termsOf: () => ({}) },
}).default;

// In-memory write recorder for the setup boundary only. Any commerce delegate fails the test.
function setup() {
  const tx = { $queryRaw: async (_, key) => assert.equal(key, 'onboarding:venue') };
  const tables = {};
  const allowed = 'storeSettings role paymentProvider room seatingChart chartSection seat agency artist promoCode dateHold event priceLevel priceLevelPhase seatInventory eventArtist offer eventExpense productionHold auditEvent';
  for (const model of allowed.split(' ')) {
    const rows = tables[model] = [];
    const match = where => row => Object.entries(where).every(([k, v]) => row[k] === v);
    const create = ({ data }) => {
      const row = { id: model + rows.length, ...data };
      rows.push(row);
      return row;
    };
    const first = ({ where, include }) => {
      const row = rows.find(match(where));
      if (row && include?.chartSection_chart) return { ...row, chartSection_chart: tables.chartSection.filter(s => s.chartId === row.id) };
      return row;
    };
    tx[model] = {
      create, createMany: ({ data }) => data.forEach(item => create({ data: item })),
      findUnique: first, findFirst: first, findMany: ({ where, take }) => rows.filter(match(where)).slice(0, take),
      update: ({ where, data }) => Object.assign(rows.find(match(where)), data),
    };
  }
  for (const model of ['ticketOrder', 'ticketOrderLine', 'ticket', 'scanEvent', 'merchSales', 'settlement', 'artistPayment', 'payment']) {
    Object.defineProperty(tx, model, { get() { assert.fail('Unexpected onboarding transaction: ' + model); } });
  }
  const context = { session: { itemId: 'operator', data: { role: { canManageOnboarding: true } } }, prisma: { $transaction: run => run(tx) } };
  const one = (section, data) => seedVenue(null, { section, data }, context);
  async function run(currentJsonData) {
    let complete = false;
    const { useOnboardingApi } = load('platform/onboarding/hooks/useOnboardingApi', {
      react: { useRef: current => ({ current }) },
      'graphql-request': { GraphQLClient: class {
        async request(query, { section, data }) {
          assert.match(query, /seedVenue/);
          return { seedVenue: await one(section, data) };
        }
      } },
      '../utils/seedRecords': records,
      '../actions/onboarding': { startOnboarding: async () => ({ success: true }), completeOnboarding: async () => { complete = true; return { success: true }; } },
    });
    const noop = () => {};
    let error;
    await useOnboardingApi({ currentJsonData, setProgress: noop, setItemLoading: noop, setItemCompleted: noop,
      setItemError: noop, setStep: noop, setError: message => { error = message; }, setSettingsReview: noop,
      setIsLoading: noop, resetOnboardingState: noop }).runOnboarding();
    assert.equal(error, null);
    assert.ok(complete);
  }
  return { tables, run, one, context };
}

for (const template of ['minimal', 'full']) test(template + ' sets up operable events without transactions', async () => {
  const { run, tables } = setup();
  const data = getSeedForTemplate(template, seed);
  await run(data);
  assert.equal(tables.event.length, data.events.length);
  assert.ok(tables.event.some(e => e.status === 'on_sale'));
  assert.equal(tables.room.length, data.rooms.length);
  assert.equal(tables.artist.length, data.artists.length);
  assert.equal(tables.paymentProvider.length, data.paymentProviders.length);
  assert.equal(tables.role.length, data.roles.length);
  assert.equal(tables.storeSettings.length, 1);
  assert.equal(tables.offer.length, tables.event.length);
  assert.ok(tables.offer.every(o => o.status === 'draft' && !o.acceptedTerms));
  assert.ok(tables.eventExpense.every(e => e.actualCents === 0));
  assert.ok(tables.priceLevel.length && tables.priceLevel.every(l => !l.sold));
  assert.ok(tables.priceLevelPhase.every(p => !p.sold));
  assert.equal(tables.auditEvent.length, tables.event.length);
  if (template === 'full') {
    assert.ok(tables.seatInventory.some(s => s.status === 'open'));
    assert.ok(tables.seatInventory.some(s => s.status === 'reserved_hold'));
    assert.ok(tables.seatInventory.every(s => ['open', 'reserved_hold', 'killed'].includes(s.status)));
    assert.ok(tables.priceLevelPhase.length && tables.dateHold.length && tables.promoCode.length);
  }
  // Prior operator activity must be left as found, not reset on retry.
  tables.priceLevel[0].sold = 4;
  tables.offer[0].status = 'contracted';
  const before = JSON.stringify(tables);
  await run(data);
  assert.ok(JSON.stringify(tables) === before, 'setup retry changed persisted records');
});

test('old historical records are reused, but new history is not imported', async () => {
  const { tables, one, context } = setup();
  const past = { title: 'Past show', showDays: -4, status: 'settled', past: { scanned: true, settlement: 'final' } };
  await assert.rejects(one('event', past), /upcoming/);
  await assert.rejects(one('event', { ...past, showDays: 2 }), /upcoming/);
  await assert.rejects(one('event', { ...past, status: 'on_sale' }), /upcoming/);
  assert.equal(tables.event.length, 0);
  tables.event.push({ id: 'prior', ...past });
  assert.deepEqual(await one('event', past), { id: 'prior' });
  context.session.data.role.canManageOnboarding = false;
  await assert.rejects(one('event', past), /role/);
});

test('custom setup cannot import historical amounts, approvals or payment relations', async () => {
  const { run, tables } = setup();
  const data = structuredClone(getSeedForTemplate('minimal', seed));
  const event = data.events[0];
  event.past = { settlement: 'final', scanned: true };
  Object.assign(event.deal, { acceptedTerms: {}, status: 'settled', event: { create: {} } });
  await run(data);
  assert.equal(tables.event[0].status, 'on_sale');
  assert.equal(tables.offer[0].status, 'draft');
  assert.equal(tables.offer[0].guaranteeCents, event.deal.guaranteeCents);
  assert.ok(!tables.offer[0].acceptedTerms && !tables.offer[0].event);
  assert.ok(tables.eventExpense.every(e => e.actualCents === 0));
});
