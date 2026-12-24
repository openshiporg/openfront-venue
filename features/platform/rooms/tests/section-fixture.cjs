// Persistence boundary for the sequential Rooms recovery tests. Stage changes until
// the callback succeeds. Checking lock requests here does not test PostgreSQL locking.
const assert = require('node:assert/strict');

function seat(i) {
  return {
    row: 'A', number: String(i), label: 'North A-' + i, x: i, y: 0,
    accessible: i === 1, companion: i === 2, obstructed: i === 3,
    status: i % 7 ? 'sellable' : 'killed',
  };
}

function fixture() {
  const role = { canAccessDashboard: true, canManageRooms: true };
  const db = {
    role,
    live: {
      id: 'sec', chartId: 'chart', name: 'North', kind: 'reserved', sort: 0, capacity: 0,
      chart: { id: 'chart', roomId: 'room', room: { id: 'room', capacity: 1000 }, status: 'draft' },
      updatedAt: new Date('2099-12-31T23:59:59.999Z'), seats: [], events: [], records: new Map(),
    },
  };

  async function transaction(run, options) {
    assert.equal(options.isolationLevel, 'ReadCommitted');
    const section = structuredClone(db.live);
    const { seats, records } = section;
    const result = await run({
      async $queryRaw(sql, key) {
        assert.match(sql.join(''), /pg_advisory_xact_lock/);
        assert.ok(key);
      },
      user: {
        findUnique: ({ where }) => where.id === 'mgr' ? { id: 'mgr', role: db.role, hiddenAt: null } : null,
      },
      idempotencyKey: {
        findUnique: ({ where }) => structuredClone(records.get(where.idempotencyKey) ?? null),
        create({ data }) {
          assert.ok(!records.has(data.idempotencyKey));
          const row = { id: 'attempt' + (records.size + 1), ...structuredClone(data) };
          records.set(data.idempotencyKey, row);
          return structuredClone(row);
        },
        update({ where, data }) {
          const row = [...records.values()].find(r => r.id === where.id);
          assert.ok(row);
          Object.assign(row, structuredClone(data));
          return structuredClone(row);
        },
      },
      chartSection: {
        findUnique({ where }) {
          if (where.id !== section.id) return db.source?.id === where.id ? structuredClone(db.source) : null;
          return { ...structuredClone(section), _count: { seat_chartSection: seats.length } };
        },
        findMany: () => [],
        aggregate: () => ({ _sum: { capacity: 0 } }),
        updateMany({ where, data }) {
          assert.deepEqual(where, {
            id: section.id, chartId: section.chartId, updatedAt: section.updatedAt,
            name: section.name, kind: section.kind, capacity: section.capacity, sort: section.sort,
            chart: { is: { status: 'draft', roomId: 'room' } },
          });
          Object.assign(section, data);
          return { count: 1 };
        },
      },
      seat: {
        count: () => seats.filter(s => s.status === 'sellable').length,
        findMany({ where, take, cursor, skip }) {
          if (where.OR) {
            assert.equal(where.chartSectionId, db.source.id);
            return db.source.seats.filter(s => where.OR.some(p => p.row === s.row && p.number === s.number)).slice(0, take);
          }
          assert.equal(where.chartSectionId, section.id);
          const start = cursor ? seats.findIndex(s => s.id === cursor.id) + skip : 0;
          return seats.slice(start, start + take);
        },
        createManyAndReturn({ data }) {
          // Deliberately return out of order: the resolver must restore request order.
          return data.map(item => {
            assert.equal(item.chartSectionId, section.id);
            const id = 's' + (seats.length + 1);
            seats.push({ ...item, id });
            return { id, row: item.row, number: item.number };
          }).reverse();
        },
      },
      auditEvent: { create: ({ data }) => { section.events.push(data); return data; } },
    });
    db.live = section;
    return result;
  }

  db.context = {
    session: { itemId: 'mgr', listKey: 'User', data: { role } },
    prisma: { $transaction: transaction },
  };
  return db;
}

module.exports = { fixture, seat };
