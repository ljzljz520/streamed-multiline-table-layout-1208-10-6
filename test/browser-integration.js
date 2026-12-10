import test from 'node:test';
import assert from 'node:assert/strict';
import { TableParser } from '../src/parser.js';
import { ReferenceWindow } from '../src/reference.js';
import { effectiveGrid, serializeUnsigned } from '../src/corrections.js';
import { findMaterials, MISSING, PARA_SEP } from '../src/format.js';

const demo = [
  '附表说明：跨页演示。',
  '@@TBL id=D1 signed',
  '┃MT-2001 主梁构件┃A 档┃90┃',
  '@@PAGE',
  '┃MT-2002 次梁构件┃B 档┃80┃',
  '@@COLS n=4',
  '┃MT-2003 垫板构件┃D 档┃60┃现场复核一' + PARA_SEP + '现场复核二┃',
  '@@ENDTBL',
  '@@CORR WITHDRAW-COL table=D1 col=2',
  '@@TBL id=D2',
  '┃MT-2004 未签首格┃将撤回列┃末列保留┃',
  '@@ENDTBL',
  '@@CORR WITHDRAW-COL table=D2 col=1',
].join('\n');

function simulateRender(parser) {
  const rendered = [];
  parser.onEvent = (event) => {
    if (event.type === 'tableStart') rendered.push({ id: event.table.id, rows: [] });
  };
  parser.write(demo);
  parser.flush();
  for (const table of parser.tables.values()) {
    const card = rendered.find((c) => c.id === table.id);
    card.grid = effectiveGrid(table).map(({ cells }) => cells.map((e) => ({
      status: e.status === MISSING ? 'missing' : e.status,
      paragraphs: e.paragraphs,
      col: e.originalIndex,
    })));
    card.serialized = serializeUnsigned(table);
    card.breaks = table.breaks.length;
    card.late = table.colsDeclaredLate;
  }
  return rendered;
}

test('浏览器链路模拟：逐格渲染、缺列标记、跨页、撤列', () => {
  const parser = new TableParser();
  const cards = simulateRender(parser);
  assert.equal(cards.length, 2);
  const d1 = cards[0];
  assert.equal(d1.late, true);
  assert.equal(d1.breaks, 1);
  assert.equal(d1.grid[0].at(-1).status, 'missing');
  assert.deepEqual(d1.grid[2].find((cell) => cell.col === 3).paragraphs, ['现场复核一', '现场复核二']);
  assert.ok(d1.grid.every((row) => !row.some((cell) => cell.col === 2)));
  const d2 = cards[1];
  assert.equal(d2.grid[0].length, 2);
  assert.equal(d2.serialized, '┃MT-2004 未签首格┃末列保留┃');
});

test('浏览器链路模拟：两个引用窗口并发，签/未签复制内容分别正确', () => {
  const winA = new ReferenceWindow('甲班', { sourceProvider: { slice: (a, b) => byteSlice(demo, a, b) } });
  const winB = new ReferenceWindow('乙班');
  const parser = new TableParser({
    onEvent: (e) => {
      if (e.type === 'tableStart') {
        winA.registerTable(e.table);
        winB.registerTable(e.table);
      }
    },
  });
  parser.write(demo);
  parser.flush();

  const materials = new Set();
  for (const table of parser.tables.values()) {
    for (const row of table.rows) for (const cell of row.cells) {
      for (const m of findMaterials(cell.text)) materials.add(m);
    }
  }
  assert.equal(materials.size, 4);

  const signed = winA.open('MT-2001');
  assert.equal(signed.citations[0].signed, true);
  assert.equal(signed.citations[0].copyText, '┃MT-2001 主梁构件┃A 档┃90┃');
  assert.deepEqual([signed.citations[0].origin.start, signed.citations[0].origin.end].map(Number).some((n) => n > 0), true);

  const unsigned = winB.open('MT-2004');
  assert.equal(unsigned.citations[0].signed, false);
  assert.equal(unsigned.citations[0].copyText, '┃MT-2004 未签首格┃末列保留┃');
  assert.deepEqual(unsigned.citations[0].newColumnBoundaries, [0, 2]);

  assert.equal(winA.records.length, 1);
  assert.equal(winB.records.length, 1);
  winA.open('MT-2002');
  assert.equal(winA.records.length, 2);
  assert.equal(winB.records.length, 1);
});

function byteSlice(text, start, end) {
  const enc = new TextEncoder();
  let bytes = 0;
  let s = 0;
  let e = text.length;
  for (let i = 0; i <= text.length; i += 1) {
    if (bytes === start) s = i;
    if (bytes === end) { e = i; break; }
    if (i < text.length) bytes += enc.encode(text[i]).length;
  }
  return text.slice(s, e);
}
