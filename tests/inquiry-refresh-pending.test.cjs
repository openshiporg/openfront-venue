// node --test tests/inquiry-refresh-pending.test.cjs
// After an inquiry command is saved, its buttons stay off until the refreshed status arrives.
// The real component with stand-in hooks; commands stop before transport.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const fileName = 'features/platform/inquiries/components/InquiryActions.tsx';
const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
  fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});

function inquiry(status = 'new') {
  const state = [], calls = [];
  let cursor, nodes, respond, refreshing = false, inTransition = false;
  const imports = {
    react: {
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], value => { state[i] = value; }];
      },
      useTransition: () => [refreshing, run => { inTransition = true; run(); inTransition = false; }],
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    // As in React, only a refresh started inside the transition keeps it pending.
    'next/navigation': { useRouter: () => ({ refresh() { calls.push('refresh'); refreshing = inTransition; } }) },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
    '../../lib/commands': { runTyped: (_op, _type, input) => {
      calls.push(input.status);
      return new Promise((resolve, reject) => { respond = error => error ? reject(new Error(error)) : resolve(); });
    } },
  };
  const mod = {};
  Function('exports', 'require', outputText)(mod, key => imports[key]);
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (node?.props) { nodes.push(node); visit(node.props.children); }
  }
  function draw() { cursor = 0; nodes = []; visit(mod.InquiryActions({ inquiryId: 'row', status })); }
  draw();
  const buttons = () => nodes.filter(node => node.type === 'button');
  return {
    calls,
    all: () => buttons().map(node => node.props.children),
    enabled: () => buttons().filter(node => !node.props.disabled).map(node => node.props.children),
    draft: () => nodes.find(node => node.type === 'input')?.props.value,
    error: () => nodes.find(node => node.type === 'p')?.props.children,
    write(value) { nodes.find(node => node.type === 'input').props.onChange({ target: { value } }); draw(); },
    click(text) { const work = buttons().find(node => node.props.children === text).props.onClick(); draw(); return work; },
    async answer(work, error) { respond(error); await work; draw(); },
    arrive(next) { status = next; refreshing = false; draw(); },
  };
}

for (const [label, next, after] of [['Take it', 'in_progress', ['Won', 'Lost']], ['Won', 'won', []], ['Mark lost', 'lost', []]]) {
  test(`${label}: nothing can be clicked between the save and the refreshed status`, async () => {
    const row = inquiry();
    if (next === 'lost') { row.click('Lost'); row.write('Date'); }
    const work = row.click(label);
    assert.deepEqual(row.enabled(), []);
    await row.answer(work);
    assert.deepEqual(row.calls, [next, 'refresh']);
    assert.ok(row.all().length, 'the old status is still on screen');
    assert.deepEqual(row.enabled(), []);
    row.arrive(next);
    assert.deepEqual(row.enabled(), after);
  });
}

test('a refusal frees the buttons at once and keeps the loss draft for a retry', async () => {
  const row = inquiry('in_progress');
  row.click('Lost'); row.write('Room size');
  await row.answer(row.click('Mark lost'), 'Refused');
  assert.equal(row.error(), 'Refused');
  assert.equal(row.draft(), 'Room size');
  assert.deepEqual(row.enabled(), ['Won', 'Mark lost']);
  assert.deepEqual(row.calls, ['lost']);
  await row.answer(row.click('Mark lost'));
  assert.deepEqual(row.calls, ['lost', 'lost', 'refresh']);
  assert.equal(row.error(), undefined);
  assert.deepEqual(row.enabled(), []);
});

test('normal: an inquiry is taken, then won, with one refresh each', async () => {
  const row = inquiry();
  assert.deepEqual(row.enabled(), ['Take it', 'Won', 'Lost']);
  await row.answer(row.click('Take it'));
  row.arrive('in_progress');
  await row.answer(row.click('Won'));
  row.arrive('won');
  assert.deepEqual(row.all(), []);
  assert.deepEqual(row.calls, ['in_progress', 'refresh', 'won', 'refresh']);
});
