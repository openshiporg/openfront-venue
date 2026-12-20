// Run from the repository root: node --test tests/upcoming-dates.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const fs = require('node:fs')

function load(fileName, ports = {}) {
  const source = fs.readFileSync('features/storefront/' + fileName, 'utf8')
  const compiled = ts.transpileModule(source, {fileName, reportDiagnostics:true, compilerOptions:{
    target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX,
  }})
  assert.deepEqual(compiled.diagnostics, [])
  const out = {}
  Function('exports','require',compiled.outputText)(out, name => {
    assert.ok(Object.hasOwn(ports,name),name)
    return ports[name]
  })
  return out
}
const jsx = (type,props) => ({type,props})
const text = n => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : String(n ?? '')
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n,...nodes(n.props.children)] : []
const format = load('lib/format.ts')
const dated = {id:'a',title:'First',status:'announced',showAt:'2099-01-02T02:00:00Z',doorsAt:'2099-01-02T01:00:00Z'}
const pending = {id:'b',title:'Second',status:'postponed',showAt:null,doorsAt:null}
async function list(...rows) {
  let query
  const Event = {findMany:async args => {query = args; return rows}}
  const content = load('lib/content.ts',{'@/features/keystone/context':{keystoneContext:{sudo:()=>({query:{Event}})}}})
  const {EventsHome} = load('screens/EventsHome.tsx',{
    '../lib/content':content, '../lib/format':format, '../lib/ui':{}, '../components/Photo':{},
    'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'}, 'next/link':{default:'link'},
  })
  const data = await content.listedShows()
  assert.equal(data.shows.length,rows.length)
  assert.ok(query.where.OR.some(rule => rule.showAt.equals === null))
  assert.ok(query.where.OR.some(rule => Date.parse(rule.showAt.gt) > 0))
  const all = nodes(EventsHome(data))
  return {copy:all.filter(n=>n.type==='p').map(text),items:all.filter(n=>n.type==='li').map(text),
    links:all.filter(n=>n.type==='link').map(n=>n.props.href)}
}
test('undated lead does not become a December show',async()=>{
  assert.equal((await list(pending)).copy[0],'Date TBA · Postponed')
})
test('undated lead has no invented doors time',async()=>{
  assert.equal((await list(pending)).copy.at(-1),'Doors TBA')
})
test('undated row has no epoch day or clock',async()=>{
  const view = await list(dated,pending)
  assert.match(view.items[0],/Date TBA/)
  assert.doesNotMatch(view.items[0],/Dec|Jan|AM|PM/)
})
test('known date with unset doors keeps its local show time',async()=>{
  const view = await list({...dated,doorsAt:null})
  assert.match(view.copy[0],/Jan 1 · 6:00 PM/)
  assert.equal(view.copy.at(-1),'Doors TBA')
})
test('date and doors are independent',async()=>{
  const view = await list({...pending,doorsAt:dated.doorsAt})
  assert.equal(view.copy[0],'Date TBA · Postponed')
  assert.equal(view.copy.at(-1),'Doors 5:00 PM')
})
test('room timezone retained across midnight',async()=>{
  const view = await list({...dated,room:{id:'tokyo',name:'Hall',timezone:'Asia/Tokyo'}})
  assert.match(view.copy[0],/Jan 2 · 11:00 AM · On sale soon/)
  assert.equal(view.copy[2],'Doors 10:00 AM')
  assert.equal(view.copy.at(-1),'1 upcoming show')
})
test('dated list row keeps local day and clock',async()=>{
  const view = await list(pending,dated)
  assert.match(view.items[0],/1JanFirst6:00 PM/)
})
test('lead and secondary links stay scoped to their shows',async()=>{
  assert.deepEqual((await list(dated,pending)).links,Array(3).fill('/events/a').concat(Array(3).fill('/events/b')))
})
test('empty list stays empty',async()=>{
  assert.deepEqual((await list()).copy,['No shows are listed right now.'])
})
