import test from 'node:test';
import assert from 'node:assert/strict';
import { TableParser, buildDocument } from '../src/parser.js';
import { feedWhole, feedBytes, feedBurst, mulberry32 } from '../src/generator.js';
import { effectiveGrid, serializeUnsigned, visibleCols, withdrawnIndices } from '../src/corrections.js';
import { ReferenceWindow } from '../src/reference.js';
import { MISSING, CELL_SEP, PARA_SEP } from '../src/format.js';

const source = [
  '附表说明：本表跨页，列数声明迟到。',
  '@@TBL id=X1 signed',
  '┃MT-2001 主梁┃A 档┃90┃',
  '┃MT-2002 次梁┃B 档┃80┃',
  '@@PAGE',
  '┃MT-2003 系杆┃C 档┃70┃',
  '@@COLS n=4',
  '┃MT-2004 垫板┃D 档┃60┃复核段落一 复核段落二┃',
  '@@ENDTBL',
  '@@CORR WITHDRAW-COL table=X1 col=2',
  '正文继续，更正已送达。',
].join('\n');

for (const [label, feed] of [
  ['whole', (p) => feedWhole(p, source)],
  ['bytes', (p) => feedBytes(p, source)],
  ['burst', (p) => feedBurst(p, source, mulberry32(55))],
]) {
  test(`跨页+迟到列声明+撤列 · ${label}`, () => {
    const parser = new TableParser();
    feed(parser);
    const table = parser.tables.get('X1');
    assert.ok(table.signed);
    assert.equal(table.breaks.length, 1);
    assert.equal(table.colsDeclaredLate, true);
    assert.equal(table.declaredCols, 4);

    const grid = effectiveGrid(table);
    assert.deepEqual(withdrawnIndices(table), [2]);
    assert.deepEqual(visibleCols(table), [0, 1, 3]);
    assert.equal(grid.length, 4);

    for (const row of grid.slice(0, 3)) {
      const missing = row.cells.filter((cell) => cell.status === MISSING);
      assert.equal(missing.length, 1);
      assert.equal(missing[0].originalIndex, 3);
    }
    assert.equal(grid[0].cells[0].paragraphs[0], 'MT-2001 主梁');
    assert.deepEqual(grid[3].cells[2].paragraphs, ['复核段落一', '复核段落二']);
    assert.ok(!grid[3].cells.some((cell) => cell.originalIndex === 2));

    const unsignedCopy = serializeUnsigned(table);
    const copyLines = unsignedCopy.split('\n');
    assert.ok(copyLines[0].includes('<MISSING:col=4>'));
    assert.ok(copyLines[0].startsWith(CELL_SEP));
    assert.ok(!copyLines[0].includes('90'));
    assert.ok(copyLines[3].includes('复核段落一' + PARA_SEP + '复核段落二'));
    assert.ok(copyLines.every((line) => line.split(CELL_SEP).length - 2 === 3));
  });
}

test('已签原引文按原件位置回溯，未签表格按新列界复制；两窗口并发互不串台', () => {
  const signedText = [
    '@@TBL id=S1 signed',
    '@@COLS n=2',
    '┃MT-3001 原件首格┃原值┃',
    '┃MT-3002 原件次格┃原值┃',
    '@@ENDTBL',
  ].join('\n');
  const unsignedText = [
    '@@TBL id=U1',
    '@@COLS n=3',
    '┃MT-3001 未签首格┃将撤回┃末列┃',
    '@@ENDTBL',
    '@@CORR WITHDRAW-COL table=U1 col=1',
  ].join('\n');

  const provider = { slice: (a, b) => sourceSlice(signedText, a, b) };
  const winA = new ReferenceWindow('甲班', { sourceProvider: provider });
  const winB = new ReferenceWindow('乙班');

  const pA = new TableParser({ onEvent: (e) => { if (e.type === 'tableStart') winA.registerTable(e.table); } });
  feedWhole(pA, signedText);
  const pB = new TableParser({ onEvent: (e) => { if (e.type === 'tableStart') winB.registerTable(e.table); } });
  feedBytes(pB, unsignedText);

  const a = winA.open('MT-3001');
  const b = winB.open('MT-3001');
  assert.equal(a.citations[0].signed, true);
  assert.equal(a.citations[0].copyText, '┃MT-3001 原件首格┃原值┃');
  assert.equal(a.citations[0].origin.start, signedTable(signedText).rowStart);
  assert.ok(a.citations[0].origin.end > a.citations[0].origin.start);

  assert.equal(b.citations[0].signed, false);
  assert.deepEqual(b.citations[0].withdrawn, [1]);
  assert.deepEqual(b.citations[0].newColumnBoundaries, [0, 2]);
  assert.equal(b.citations[0].copyText, '┃MT-3001 未签首格┃末列┃');
  assert.ok(!b.citations[0].copyText.includes('将撤回'));

  const again = winA.open('MT-3002');
  assert.equal(winA.records.length, 2);
  assert.equal(winB.records.length, 1);
  assert.equal(again.citations[0].copyText, '┃MT-3002 原件次格┃原值┃');
  assert.equal(winB.open('MT-9999'), null);
});

function sourceSlice(text, start, end) {
  let bytes = 0;
  let s = 0;
  let e = text.length;
  const enc = new TextEncoder();
  for (let i = 0; i <= text.length; i += 1) {
    if (bytes === start) s = i;
    if (bytes === end) { e = i; break; }
    if (i < text.length) bytes += enc.encode(text[i]).length;
  }
  return text.slice(s, e);
}

function signedTable(text) {
  const p = new TableParser();
  feedWhole(p, text);
  return { rowStart: p.tables.get('S1').rows[0].start };
}

test('缺列绝不被静默填成空数据，序列化与事件均可识别', () => {
  const text = [
    '@@TBL id=L1',
    '┃只有一列┃',
    '@@COLS n=3',
    '┃齐┃了┃三列┃',
    '@@ENDTBL',
  ].join('\n');
  const errors = [];
  const parser = new TableParser({ onEvent: (e) => { if (e.type === 'error') errors.push(e); } });
  feedBurst(parser, text, mulberry32(123));
  const grid = effectiveGrid(parser.tables.get('L1'));
  assert.equal(grid[0].cells[0].status, 'filled');
  assert.equal(grid[0].cells[1].status, MISSING);
  assert.equal(grid[0].cells[2].status, MISSING);
  const serialized = serializeUnsigned(parser.tables.get('L1'));
  assert.ok(serialized.split('\n')[0].includes('<MISSING:col=2>'));
  assert.ok(serialized.split('\n')[0].includes('<MISSING:col=3>'));
  assert.equal(errors.length, 0);
});

test('撤列更正指向未知表时产生错误事件且不污染其他表', () => {
  const text = ['@@TBL id=OK', '@@COLS n=1', '┃x┃', '@@ENDTBL', '@@CORR WITHDRAW-COL table=NOPE col=0'].join('\n');
  const errors = [];
  const parser = new TableParser({ onEvent: (e) => { if (e.type === 'error') errors.push(e); } });
  feedWhole(parser, text);
  assert.equal(errors.length, 1);
  assert.deepEqual(withdrawnIndices(parser.tables.get('OK')), []);
});

test('文档模型中表外正文、表格、跨页标记并存', () => {
  const doc = buildDocument((p) => p.write(source));
  const types = doc.nodes.map((n) => n.type);
  assert.deepEqual(types.filter((t) => t !== 'error'), ['para', 'table', 'para']);
  const tableNode = doc.nodes.find((n) => n.type === 'table');
  assert.equal(tableNode.table.breaks.length, 1);
  assert.equal(tableNode.table.corrections.length, 1);
});
