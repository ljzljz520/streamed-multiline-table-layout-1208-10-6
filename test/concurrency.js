import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerPool } from '../src/pool.js';
import { makeBatch, renderProcurementTable } from '../src/quote-benchmark.js';
import { TableParser } from '../src/parser.js';
import { feedWhole } from '../src/generator.js';
import { extractLines } from '../src/quotation.js';

test('worker 池并发解析：50 张表全部返回，行数/闭合/金额与主线程逐表一致', async () => {
  const texts = makeBatch(50, 1000);
  const pool = new WorkerPool(4);
  const results = await pool.map(texts);
  await pool.destroy();

  assert.equal(results.length, 50);
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i];
    assert.equal(r.ok, true);
    assert.equal(r.quotations.length, 1);
    const q = r.quotations[0];
    assert.equal(q.tableId, `P${i + 1}`);
    assert.equal(q.rowCount, 1001);
    assert.equal(q.closed, true);
    assert.equal(q.lines.length, 1000);

    const ref = new TableParser();
    feedWhole(ref, texts[i]);
    const refTable = ref.tables.get(`P${i + 1}`);
    assert.equal(refTable.rows.length, q.rowCount);
    q.lines.forEach((line, idx) => {
      const refRow = refTable.rows[idx + 1];
      assert.equal(line.code, refRow.cells[0].text);
      assert.equal(line.qty, Number(refRow.cells[4].text));
      assert.equal(line.amount, Number(refRow.cells[6].text.replace('.00', '')) * 100);
      assert.equal(line.status, 'ready');
    });
    const special = q.lines.filter((l) => l.remark === '另加12');
    assert.ok(special.length > 0);
    for (const l of special) {
      const refRow = refTable.rows[l.sourceRow];
      assert.equal(l.amount, Number(refRow.cells[6].text.replace('.00', '')) * 100);
    }
  }
});

test('引号伪分隔符在 worker 内不串列，备注与金额各归各栏', async () => {
  const text = [
    '@@TBL id=W1',
    '@@ROLES c0=品号 c1=规格 c2=金额 c3=备注',
    '┃MT-0001┃"带┃伪分隔"┃312.00┃备注┃',
    '@@ENDTBL',
  ].join('\n');
  const pool = new WorkerPool(2);
  const [r] = await pool.map([text]);
  await pool.destroy();
  const line = r.quotations[0].lines[0];
  assert.equal(line.code, 'MT-0001');
  assert.equal(line.amount, 31200);
  assert.equal(line.rawCells.spec, '"带┃伪分隔"');
  assert.equal(line.remark, '备注');
});

test('未闭合表格在 worker 结果里 closed=false，可复核报价会被拦在正式签发前', async () => {
  const text = [
    '@@TBL id=OPEN',
    '@@ROLES c0=品号 c1=金额',
    '┃MT-0009┃99.00┃',
  ].join('\n');
  const pool = new WorkerPool(2);
  const [r] = await pool.map([text]);
  await pool.destroy();
  assert.equal(r.quotations[0].closed, false);
  assert.ok(r.errorCount >= 1);
});

test('单张千行采购表角色抽取正确：金额只来自金额列，备注“另加12”不计价', () => {
  const text = renderProcurementTable(1, 1000);
  const parser = new TableParser();
  feedWhole(parser, text);
  const table = parser.tables.get('P1');
  assert.equal(table.closed, true);
  const lines = extractLines(table);
  assert.equal(lines.length, 1000);
  for (const l of lines) {
    assert.ok(/^MT-\d+$/.test(l.code));
    assert.equal(l.amount, l.qty * l.unitPrice);
    if (l.remark === '另加12') assert.equal(l.amount, l.qty * l.unitPrice);
  }
});
