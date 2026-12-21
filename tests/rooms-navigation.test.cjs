// Run from the repository root: node --test tests/rooms-navigation.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const fs = require('node:fs')

function load(fileName, ports = {}) {
  const source = fs.readFileSync(fileName.startsWith('app/') ? fileName : 'features/storefront/' + fileName, 'utf8')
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
const ports = {'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'}, 'next/link':{default:'link'}}
const {SiteMenu} = load('components/SiteMenu.tsx',{
  ...ports, react:{useState:()=>[false,()=>{}],useEffect:()=>{}},'next/navigation':{usePathname:()=>'/events/one'},
  '@radix-ui/react-dialog':{},'lucide-react':{},
})
const layout = load('app/(storefront)/layout.tsx',{
  ...ports,'@/features/storefront/components/StoreLogoMark':{},
  '@/features/storefront/components/SiteMenu':{SiteMenu},
  '@/features/storefront/lib/session':{currentCustomer:async()=>null,storeContact:async()=>({name:'Hall'})},
}).default
const {EventsHome} = load('screens/EventsHome.tsx',{
  ...ports,'../lib/content':{billLine:()=>'',genreOf:()=>''},'../lib/format':format,'../lib/ui':{},'../components/Photo':{},
})
const room = {id:'r',name:'North Hall',city:'Portland',shows:1}
const show = {id:'one',title:'Opening',status:'announced',showAt:'2099-01-02T02:00:00Z',doorsAt:null}
async function directory(shows,rooms) {
  const page = nodes(await layout({children:EventsHome({shows,rooms})}))
  const menu = page.find(n=>n.type===SiteMenu)
  const links = nodes(SiteMenu(menu.props)).filter(n=>n.type==='link' && text(n)==='Rooms')
  assert.equal(links.length,2)
  for (const link of links) {
    const url = new URL(link.props.href,'https://example.org/events/one')
    assert.equal(url.pathname,'/')
    assert.equal(url.hash,'#rooms')
    assert.equal(page.filter(n=>n.props.id===url.hash.slice(1)).length,1)
  }
  return page.find(n=>n.props.id==='rooms')
}
test('both Rooms links resolve with an empty schedule',async()=>{
  const section = await directory([],[])
  assert.match(text(section),/Room details are unavailable/)
  assert.equal(nodes(section).some(n=>n.type==='ul'),false)
})
test('a show without a room still has a Rooms destination',async()=>{
  assert.match(text(await directory([show],[])),/Room details are unavailable/)
})
test('the destination accepts focus and has a matching heading',async()=>{
  const section = await directory([{...show,room}],[room])
  assert.equal(section.props.tabIndex,-1)
  assert.equal(nodes(section).find(n=>n.type==='h2').props.id,section.props['aria-labelledby'])
})
test('one room retains its address and count without an empty notice',async()=>{
  const section = await directory([{...show,room}],[room])
  assert.match(text(section),/North HallPortland1 upcoming show/)
  assert.doesNotMatch(text(section),/unavailable/)
})
test('multiple rooms share a single directory destination',async()=>{
  const other = {...room,id:'s',name:'South Hall'}
  const section = await directory([{...show,room},{...show,id:'two',room:other}],[room,other])
  assert.deepEqual(nodes(section).filter(n=>n.type==='h3').map(text),['North Hall','South Hall'])
})
