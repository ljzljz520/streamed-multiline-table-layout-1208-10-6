import test from 'node:test';
import assert from 'node:assert/strict';
import { TableParser } from '../src/parser.js';
import { feedWhole, feedBytes, feedBurst, mulberry32 } from '../src/generator.js';
import { effectiveGrid } from '../src/corrections.js';

function parseEveryWay(text, seed = 17) {
  const out = {};
  for (const [mode, feed] of [
    ['whole', (p) => feedWhole(p, text)],
    ['bytes', (p) => feedBytes(p, text)],
    ['burst', (p) => feedBurst(p, text, mulberry32(seed))],
  ]) {
    const parser = new TableParser();
    feed(parser);
    out[mode] = parser;
  }
  return out;
}

// 新增喂给方式：随机长度字节包（模拟不规则 MTU），且允许多字节字符被拦腰切开。
function feedRandomBytePackets(parser, text, rng) {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  let i = 0;
  while (i < bytes.length) {
    const len = 1 + Math.floor(rng() * 7);
    parser.write(decoder.decode(bytes.subarray(i, i + len), { stream: true }));
    i += len;
  }
  parser.write(decoder.decode());
  parser.flush();
}

test('单字节、突发、随机字节包三种喂给结果与整表解析逐格一致', () => {
  const text = [
    '@@TBL id=R1 signed',
    '@@COLS n=4',
    '┃MT-1001 主梁┃A档┃90.00┃备注┃',
    '┃MT-1002 次梁┃B档┃80.50┃',
    '@@PAGE',
    '┃MT-1003 系杆┃C档┃70.00┃跨页续单┃',
    '@@ENDTBL',
  ].join('\n');

  const ref = new TableParser();
  feedWhole(ref, text);
  const refGrid = effectiveGrid(ref.tables.get('R1'));

  for (const mode of ['bytes', 'burst']) {
    const parser = new TableParser();
    if (mode === 'bytes') feedBytes(parser, text);
    else feedBurst(parser, text, mulberry32(31));
    assert.deepEqual(effectiveGrid(parser.tables.get('R1')), refGrid, `${mode} 网格不一致`);
  }

  const rng = mulberry32(777);
  const chaos = new TableParser();
  feedRandomBytePackets(chaos, text, rng);
  assert.deepEqual(effectiveGrid(chaos.tables.get('R1')), refGrid, '随机字节包网格不一致');
  assert.equal(chaos.errors.length, 0);
});

test('引号内的列分隔符只是文字：三种喂给都不串列', () => {
  const text = [
    '@@TBL id=Q1',
    '@@COLS n=4',
    '┃MT-2001┃"规格里带┃伪分隔"┃12┃300.00┃',
    '┃MT-2002┃正常规格┃5┃125.50┃',
    '@@ENDTBL',
  ].join('\n');

  const parsed = parseEveryWay(text);
  for (const [mode, parser] of Object.entries(parsed)) {
    const row = parser.tables.get('Q1').rows[0];
    assert.equal(row.cells.length, 4, `${mode}: 列数被引号内分隔符撑破`);
    assert.equal(row.cells[1].text, '"规格里带┃伪分隔"', `${mode}: 引号内容被切碎`);
    assert.equal(row.cells[2].text, '12', `${mode}: 串列`);
    assert.equal(parser.errors.length, 0, `${mode}: 不应报错`);
  }
});

test('引号嵌套多个伪分隔符且跨多字节边界，逐字节喂给仍只认真实列界', () => {
  const text = [
    '@@TBL id=Q2',
    '@@COLS n=3',
    '┃MT-3001┃"A┃B┃C 中文混排"┃9.90┃',
    '@@ENDTBL',
  ].join('\n');
  const parser = new TableParser();
  feedBytes(parser, text);
  const row = parser.tables.get('Q2').rows[0];
  assert.equal(row.cells.length, 3);
  assert.equal(row.cells[1].text, '"A┃B┃C 中文混排"');
  assert.equal(row.cells[2].text, '9.90');
  assert.equal(parser.errors.length, 0);
});

test('未收口闭合的引号产生错误事件并标记行畸形，但不吞掉后续行', () => {
  const text = [
    '@@TBL id=Q3',
    '@@COLS n=2',
    '┃MT-4001┃"没闭合的引号┃',
    '┃MT-4002┃下一行正常┃',
    '@@ENDTBL',
  ].join('\n');
  const parser = new TableParser();
  feedBurst(parser, text, mulberry32(5));
  assert.ok(parser.errors.some((e) => /unclosed quote/.test(e.message)));
  assert.equal(parser.tables.get('Q3').rows[0].malformed, true);
  assert.equal(parser.tables.get('Q3').rows[1].cells[1].text, '下一行正常');
  assert.equal(parser.tables.get('Q3').closed, true);
});

test('缺少 ENDTBL 的表格标记 closed=false 并挂错误，正式报价可据此拦截', () => {
  const text = [
    '@@TBL id=OPEN',
    '@@COLS n=2',
    '┃MT-5001┃100.00┃',
  ].join('\n');
  const parser = new TableParser();
  feedBytes(parser, text);
  const table = parser.tables.get('OPEN');
  assert.equal(table.closed, false);
  assert.ok(parser.errors.some((e) => /missing @@ENDTBL/.test(e.message)));
  assert.ok(table.errors.some((e) => /missing @@ENDTBL/.test(e.message)));
});

test('@@ROLES 与 @@UNIT 指令在乱序字节流下落点正确', () => {
  const text = [
    '@@TBL id=U1',
    '@@COLS n=3',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-6001┃套┃100.00┃',
    '@@PAGE',
    '┃MT-6002┃┃200.00┃',
    '@@UNIT table=U1 col=1 unit=套 carry',
    '@@ENDTBL',
  ].join('\n');
  const rng = mulberry32(909);
  const parser = new TableParser();
  feedRandomBytePackets(parser, text, rng);
  const table = parser.tables.get('U1');
  assert.equal(table.roleMap.get(0), 'code');
  assert.equal(table.roleMap.get(2), 'amount');
  assert.equal(table.unitDirectives.length, 1);
  assert.equal(table.unitDirectives[0].unit, '套');
  assert.equal(table.unitDirectives[0].carry, true);
  assert.equal(parser.errors.length, 0);
});

test('非法 @@UNIT 指令报错且不入表，合法指令不受污染', () => {
  const text = [
    '@@TBL id=U2',
    '@@COLS n=2',
    '┃MT-7001┃50.00┃',
    '@@UNIT col=x unit=套',
    '@@UNIT col=0 unit=根',
    '@@ENDTBL',
  ].join('\n');
  const parser = new TableParser();
  feedWhole(parser, text);
  const table = parser.tables.get('U2');
  assert.equal(table.unitDirectives.length, 1);
  assert.equal(table.unitDirectives[0].unit, '根');
  assert.ok(parser.errors.some((e) => /invalid unit directive/.test(e.message)));
});

test('直接喂 Uint8Array 与字符串结果一致（多字节字符跨 chunk 还原）', () => {
  const text = ['@@TBL id=B1', '@@COLS n=2', '┃MT-8001 中文┃金额┃', '@@ENDTBL'].join('\n');
  const bytes = new TextEncoder().encode(text);
  const p1 = new TableParser();
  const p2 = new TableParser();
  for (let i = 0; i < bytes.length; i += 3) p1.write(bytes.subarray(i, i + 3));
  p1.flush();
  p2.write(text);
  p2.flush();
  assert.deepEqual(
    effectiveGrid(p1.tables.get('B1')),
    effectiveGrid(p2.tables.get('B1')),
  );
});
