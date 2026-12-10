import test from 'node:test';
import assert from 'node:assert/strict';
import { TableParser, buildDocument } from '../src/parser.js';
import { generateSuite, expectedGrid, feedWhole, feedBytes, feedBurst, mulberry32 } from '../src/generator.js';
import { effectiveGrid, activeCols, withdrawnIndices } from '../src/corrections.js';
import { MISSING } from '../src/format.js';

function parseWith(text, mode, seed) {
  const parser = new TableParser();
  if (mode === 'whole') feedWhole(parser, text);
  if (mode === 'bytes') feedBytes(parser, text);
  if (mode === 'burst') feedBurst(parser, text, mulberry32(seed));
  return parser;
}

function gridSnapshot(table) {
  return effectiveGrid(table).map(({ cells }, r) => ({
    rowIndex: r,
    cells: cells.map((entry) => ({
      status: entry.status === MISSING ? 'missing' : entry.status,
      paragraphs: entry.paragraphs,
      originalIndex: entry.originalIndex,
    })),
  }));
}

const suite = generateSuite(40);

for (const mode of ['whole', 'bytes', 'burst']) {
  test(`40 张表稿 · ${mode} 喂给 · 逐格文字与行列结构对拍`, () => {
    const parser = parseWith(suite.text, mode, 99);
    assert.equal(parser.tables.size, 40);
    for (const spec of suite.specs) {
      const table = parser.tables.get(spec.id);
      assert.ok(table, `缺表 ${spec.id}`);
      assert.equal(table.signed, spec.signed);
      assert.equal(table.declaredCols, spec.cols);
      assert.equal(activeCols(table), spec.cols);
      assert.equal(table.rows.length, spec.rows.length);
      assert.equal(table.colsDeclaredLate, spec.lateCols);
      if (spec.withdrawCol !== null) {
        assert.deepEqual(withdrawnIndices(table), [spec.withdrawCol]);
      } else {
        assert.deepEqual(withdrawnIndices(table), []);
      }
      if (spec.pageBreakAt !== null) assert.equal(table.breaks.length, 1);
      assert.deepEqual(gridSnapshot(table), expectedGrid(spec));
    }
  });
}

test('格内多段落逐字保留，段落分隔不被当成行/表边界', () => {
  const text = [
    '@@TBL id=ML signed',
    '@@COLS n=2',
    '┃首段 次段 第三段┃普通┃',
    '',
    '续到首列第四段',
    '┃┃┃',
    '@@ENDTBL',
  ].join('\n');
  const parser = parseWith(text, 'bytes', 7);
  const table = parser.tables.get('ML');
  const grid = effectiveGrid(table);
  assert.deepEqual(grid[0].cells[0].paragraphs, ['首段', '次段', '第三段', '续到首列第四段']);
  assert.equal(table.rows.length, 2);
  assert.equal(grid[1].cells[0].status, 'empty');
  assert.equal(grid[1].cells[1].status, 'empty');
  assert.ok(!grid[1].cells.some((cell) => cell.paragraphs.includes('')));
});

test('空单元格与整列缺失在视图层明确区分', () => {
  const text = [
    '@@TBL id=EM',
    '@@COLS n=3',
    '┃有┃┃┃',
    '┃只┃有┃',
    '@@ENDTBL',
  ].join('\n');
  const parser = parseWith(text, 'burst', 3);
  const grid = effectiveGrid(parser.tables.get('EM'));
  assert.equal(grid[0].cells[1].status, 'empty');
  assert.equal(grid[0].cells[2].status, 'empty');
  assert.equal(grid[1].cells[0].status, 'filled');
  assert.equal(grid[1].cells[1].status, 'filled');
  assert.equal(grid[1].cells[2].status, MISSING);
  const snapshot = gridSnapshot(parser.tables.get('EM'));
  assert.equal(snapshot[1].cells[2].status, 'missing');
});

test('表外正文段落与表格交替解析', () => {
  const text = [
    '第一段正文',
    '同段第二行',
    '',
    '第二段正文',
    '@@TBL id=B1',
    '@@COLS n=1',
    '┃格内文字┃',
    '@@ENDTBL',
    '表后正文',
  ].join('\n');
  const parser = new TableParser();
  feedWhole(parser, text);
  const built = buildDocument((p) => p.write(text));
  const paras = built.nodes.filter((n) => n.type === 'para');
  assert.deepEqual(paras[0].paragraphs, ['第一段正文', '同段第二行']);
  assert.deepEqual(paras[1].paragraphs, ['第二段正文']);
  assert.deepEqual(paras[2].paragraphs, ['表后正文']);
  assert.equal(built.nodes.filter((n) => n.type === 'table').length, 1);
});
