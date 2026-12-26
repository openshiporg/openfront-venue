// node --test tests/inquiry-loss-reason.test.cjs
// Exercise the actual click handlers, stopping before transport.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const fileName = 'features/platform/inquiries/components/InquiryActions.tsx';
const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});
assert.deepEqual(diagnostics, []);

function inquiry() {
  const state = [], calls = [];
  let cursor, nodes, respond;
  const imports = {
    react: { useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = value; }];
    }, useTransition: () => [false, run => run()] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/navigation': { useRouter: () => ({ refresh: () => calls.push('refresh') }) },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
    '../../lib/commands': { runTyped(op, type, input) {
      assert.equal(op, 'workInquiry');
      assert.equal(type, 'JSON');
      assert.ok(input.idempotencyKey);
      assert.equal(input.inquiryId, 'row');
      calls.push([input.status, input.reason]);
      return new Promise((resolve, reject) => {
        respond = error => error ? reject(new Error(error)) : resolve();
      });
    } },
  };
  const mod = {};
  Function('exports', 'require', outputText)(mod, key => imports[key]);
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (node?.props) { nodes.push(node); visit(node.props.children); }
  }
  function draw(status = 'new') {
    cursor = 0; nodes = [];
    visit(mod.InquiryActions({ inquiryId: 'row', status }));
  }
  draw();
  const input = () => nodes.find(n => n.type === 'input')?.props;
  const button = text => nodes.find(n => n.type === 'button' && n.props.children === text)?.props;
  return {
    calls, draw, input, button,
    edit(value) { input().onChange({ target: { value } }); draw(); },
    click(text) { assert.ok(!button(text).disabled); const work = button(text).onClick(); draw(); return work; },
    async finish(work, error) { respond(error); await work; draw(); },
  };
}

for (const [label, status] of [['Take it', 'in_progress'], ['Won', 'won']]) {
  test(label + ' never carries the draft loss reason', async () => {
    const row = inquiry();
    row.click('Lost'); row.edit('Not submitted');
    const work = row.click(label);
    await row.finish(work);
    assert.deepEqual(row.calls, [[status, ''], 'refresh']);
    row.draw(status);
    if (status === 'in_progress') {
      row.click('Lost');
      assert.equal(row.input().value, '');
    } else assert.equal(row.button('Lost'), undefined);
  });
}

test('only an intentional loss sends the draft; refusal retains it for correction', async () => {
  const row = inquiry();
  row.click('Lost'); row.edit('  ');
  assert.ok(row.button('Mark lost').disabled);
  row.edit('Date');
  const work = row.click('Mark lost');
  assert.ok(row.button('Won').disabled);
  assert.ok(row.input().readOnly);
  await row.finish(work, 'Refused');
  assert.equal(row.input().value, 'Date');
  assert.deepEqual(row.calls, [['lost', 'Date']]);
  row.edit('Date unavailable');
  await row.finish(row.click('Mark lost'));
  assert.deepEqual(row.calls, [['lost', 'Date'], ['lost', 'Date unavailable'], 'refresh']);
  assert.equal(row.input(), undefined);
});

test('ordinary win sends no reason and refreshes once', async () => {
  const clean = inquiry();
  await clean.finish(clean.click('Won'));
  assert.deepEqual(clean.calls, [['won', ''], 'refresh']);
});

test('failed take preserves the draft for an explicit loss', async () => {
  const row = inquiry();
  row.click('Lost'); row.edit('Room size');
  await row.finish(row.click('Take it'), 'Refused');
  assert.equal(row.input().value, 'Room size');
  await row.finish(row.click('Mark lost'));
  assert.deepEqual(row.calls, [['in_progress', ''], ['lost', 'Room size'], 'refresh']);
});
