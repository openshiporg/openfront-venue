// Inquiries: an open request must stay on the page however many finished ones came in after it.
// The real page, rows and reader, queried through this repo's schema.graphql. Replaced: the GraphQL transport, the permission
// check, the page chrome and the action buttons. No DB, network or browser.
// Run from the repository root: node --test tests/inquiries-open-first.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { buildSchema, graphql } = require('graphql')

const root = path.resolve(__dirname, '..')
const jsx = (type, props) => ({ type, props })
function load(relative, ports) {
  const file = ['.tsx', '.ts'].map((extension) => path.join(root, relative) + extension).find((name) => fs.existsSync(name))
  assert.ok(file, `Missing ${relative}`)
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  assert.equal(diagnostics.length, 0, `${relative} does not parse`)
  const out = {}
  Function('exports', 'require', outputText)(out, (id) => {
    const key = id.startsWith('@/') ? id.slice(2) : id.startsWith('.') ? path.relative(root, path.resolve(path.dirname(file), id)).split(path.sep).join('/') : id
    if (Object.hasOwn(ports, key)) return ports[key]
    assert.notEqual(key, id, `Unexpected import ${id}`)
    return load(key, ports)
  })
  return out
}
const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : !n?.props ? [] : typeof n.type === 'function' ? nodes(n.type(n.props)) : [n, ...nodes(n.props.children), ...nodes(n.props.right)]
const text = (n) => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(typeof n.type === 'function' ? n.type(n.props) : n.props.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : ''

const schema = buildSchema(fs.readFileSync(path.join(root, 'schema.graphql'), 'utf8'), { assumeValid: true })
const inquiry = (id, status, minute) => ({ id, status, kind: 'show', name: id, email: `${id}@example.test`, message: 'Please call', createdAt: new Date(Date.UTC(2030, 0, 1, 0, minute)).toISOString() })
const finished = (count) => Array.from({ length: count }, (_, i) => inquiry(`won-${i}`, 'won', 100 + i))

/** `between` runs after the first list is read, as a change by another person would. */
function desk(rows, { allowed = true, between } = {}) {
  const state = { offline: false, reads: 0 }
  const matching = (where) => rows.filter((row) => !where.status || where.status.in.includes(row.status))
  const rootValue = {
    inquiriesCount: ({ where }) => matching(where).length,
    inquiries: ({ where, orderBy, take }) => {
      assert.deepEqual(orderBy.map((entry) => ({ ...entry })), [{ createdAt: 'desc' }])
      assert.ok(take > 0 && take <= 300, 'every list is bounded')
      const found = matching(where).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, take).map((row) => ({ ...row }))
      if (between) { between(rows); between = undefined }
      return found
    },
  }
  const { InquiriesPage } = load('features/platform/inquiries/screens/InquiriesPage', {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' }, 'next/link': { __esModule: true, default: 'a' }, 'lib/utils': { cn: () => '' },
    'features/dashboard/components/PageBreadcrumbs': { PageBreadcrumbs: 'nav' },
    'features/platform/lib/guard': { requireAnyPermission: async (permission) => { assert.equal(permission, 'canManageInquiries'); if (!allowed) throw new Error('Not allowed') } },
    'features/platform/inquiries/components/InquiryActions': { InquiryActions: 'InquiryActions' },
    'features/dashboard/lib/keystoneClient': { keystoneClient: async (source, variableValues) => {
      state.reads++
      if (state.offline) return { success: false, error: 'Connection lost' }
      const result = await graphql({ schema, source, rootValue, variableValues })
      return result.errors ? { success: false, error: result.errors[0].message } : { success: true, data: JSON.parse(JSON.stringify(result.data)) }
    } },
  })
  return { state, async open() {
    const all = nodes(await InquiriesPage())
    const heading = all.findIndex((node) => node.type === 'h2' && text(node) === 'Closed')
    const ids = (list) => list.filter((node) => node.type === 'InquiryActions').map((node) => node.props.inquiryId)
    return { open: ids(heading < 0 ? all : all.slice(0, heading)), closed: heading < 0 ? [] : ids(all.slice(heading)), text: all.filter((node) => node.type === 'p').map(text).join(' | ') }
  } }
}

test('an open inquiry stays workable behind 300 newer finished ones', async () => {
  const page = await desk([inquiry('waiting', 'new', 1), inquiry('taken', 'in_progress', 2), ...finished(300)]).open()
  assert.deepEqual(page.open, ['taken', 'waiting'])
  assert.equal(page.closed.length, 300)
  assert.doesNotMatch(page.text, /No open inquiries/)
})

test('finishing that inquiry moves it to Closed, and only then are there no open inquiries', async () => {
  const rows = [inquiry('waiting', 'new', 9000), ...finished(300)], venue = desk(rows)
  assert.deepEqual((await venue.open()).open, ['waiting'])
  rows[0].status = 'lost'
  const page = await venue.open()
  assert.deepEqual(page.open, [])
  assert.equal(page.closed[0], 'waiting')
  assert.match(page.text, /No open inquiries/)
})

test('a short list keeps open above closed, newest first, with no count line', async () => {
  const page = await desk([inquiry('a', 'new', 1), inquiry('b', 'won', 2), inquiry('c', 'in_progress', 3), inquiry('d', 'lost', 4)]).open()
  assert.deepEqual([page.open, page.closed], [['c', 'a'], ['d', 'b']])
  assert.doesNotMatch(page.text, /Newest/)
})

test('more open inquiries than fit are counted, not silently dropped', async () => {
  const page = await desk(Array.from({ length: 301 }, (_, i) => inquiry(`open-${i}`, 'new', i))).open()
  assert.equal(page.open.length, 300)
  assert.match(page.text, /Newest 300 of 301 open inquiries/)
})

test('an inquiry closed by someone else during the read is listed once, under Closed', async () => {
  const page = await desk([inquiry('x', 'new', 1)], { between: (rows) => { rows[0].status = 'won' } }).open()
  assert.deepEqual([page.open, page.closed], [[], ['x']])
})

test('a failed read is an error, never an empty list, and the next load recovers', async () => {
  const venue = desk([inquiry('waiting', 'new', 1)])
  venue.state.offline = true
  await assert.rejects(venue.open(), /Connection lost/)
  venue.state.offline = false
  assert.deepEqual((await venue.open()).open, ['waiting'])
})

test('without permission nothing is read', async () => {
  const venue = desk([inquiry('waiting', 'new', 1)], { allowed: false })
  await assert.rejects(venue.open(), /Not allowed/)
  assert.equal(venue.state.reads, 0)
})
