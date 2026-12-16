const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')

// Evaluate the pinned JSX only, without importing the page or starting any service.
function compile(source, bindings) {
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: 'fragment.tsx', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  assert.deepEqual(diagnostics, [])
  const exports = {}
  Function('exports', 'require', ...Object.keys(bindings), outputText)(exports, name => {
    assert.equal(name, 'react/jsx-runtime')
    return require(name)
  }, ...Object.values(bindings))
  return exports.render
}

const page = fs.readFileSync('features/platform/door/screens/DoorPage.tsx', 'utf8')
const [line] = page.split('\n').filter(line => line.includes('<ScanConsole '))
const expression = line.trim().slice(1, -1)
function ScanConsole() { throw Error('the scanner must never run in this test') }
const render = compile('export const render = current => (' + expression + ')', { ScanConsole })
const consoleAt = (id, status = 'doors') => render({ id, status })

test('switching events changes the React identity of the scanner', () => {
  assert.notEqual(consoleAt('event-a').key, consoleAt('event-b').key)
})
test('same event retains its identity and receives the selected id', () => {
  const a = consoleAt('event-a')
  assert.equal(a.type, ScanConsole)
  assert.equal(a.props.eventId, 'event-a')
  assert.equal(a.key, consoleAt('event-a', 'in_progress').key)
})
test('a completed event still does not render the scanner', () => {
  assert.equal(consoleAt('event-a', 'completed').type, 'p')
})
