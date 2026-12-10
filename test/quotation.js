import test from 'node:test';
import assert from 'node:assert/strict';
import { TableParser } from '../src/parser.js';
import { feedWhole, feedBytes, feedBurst, mulberry32 } from '../src/generator.js';
import {
  parseAmount, formatAmount, extractLines, buildQuotation, Quotation,
  readRoleMap, tableClosed, resolveUnit, isQuotable,
} from '../src/quotation.js';
import { mulberry32 as rngFactory } from '../src/generator.js';
import { PARA_SEP, splitPhysicalRow } from '../src/format.js';

function parse(text, mode = 'whole', seed = 1) {
  const parser = new TableParser();
  if (mode === 'whole') feedWhole(parser, text);
  if (mode === 'bytes') feedBytes(parser, text);
  if (mode === 'burst') feedBurst(parser, text, mulberry32(seed));
  return parser;
}

test('金额解析只认真实数字，备注里的“另加12”不会变成费用', () => {
  assert.equal(parseAmount('1,234.50'), 123450);
  assert.equal(parseAmount('90'), 9000);
  assert.equal(parseAmount('另加12'), null);
  assert.equal(parseAmount('12 元/件另加'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(formatAmount(123450), '1234.50');
  assert.equal(formatAmount(-505), '-5.05');
});

test('表头角色识别：显式表头行与 @@ROLES 指令两种声明等价', () => {
  const headerStyle = parse([
    '@@TBL id=H1',
    '┃品号┃单位┃数量┃单价┃金额┃备注┃',
    '┃MT-001┃套┃2┃10.00┃20.00┃另加12┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('H1');
  const directiveStyle = parse([
    '@@TBL id=H2',
    '@@COLS n=6',
    '@@ROLES c0=品号 c1=单位 c2=数量 c3=单价 c4=金额 c5=备注',
    '┃MT-001┃套┃2┃10.00┃20.00┃另加12┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('H2');

  assert.equal(isQuotable(headerStyle), true);
  assert.equal(isQuotable(directiveStyle), true);
  assert.deepEqual([...readRoleMap(headerStyle).entries()], [...readRoleMap(directiveStyle).entries()]);

  const linesA = extractLines(headerStyle);
  const linesB = extractLines(directiveStyle);
  assert.equal(linesA.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(linesA.map(stripDynamic))),
    JSON.parse(JSON.stringify(linesB.map(stripDynamic))),
  );
});

function stripDynamic(l) {
  return { code: l.code, qty: l.qty, amount: l.amount, unit: l.unit, remark: l.remark, status: l.status };
}

test('勾选行导出报价：品号/数量/金额逐项取自源格，备注原样展示不参与计价', () => {
  const text = [
    '@@TBL id=Q1 signed',
    '@@COLS n=6',
    '@@ROLES c0=品号 c1=单位 c2=数量 c3=单价 c4=金额 c5=备注',
    '┃MT-1001┃套┃3┃100.00┃300.00┃按期交货┃',
    '┃MT-1002┃件┃5┃20.00┃100.00┃另加12┃',
    '┃MT-1003┃块┃1┃999.99┃999.99┃┃',
    '@@ENDTBL',
  ].join('\n');

  for (const mode of ['whole', 'bytes', 'burst']) {
    const table = parse(text, mode, 42).tables.get('Q1');
    const quotation = buildQuotation('QT-1', [table], (line) => line.code !== 'MT-1003');
    assert.equal(quotation.lines.length, 2, `${mode}: 勾选过滤失效`);
    const [a, b] = quotation.lines;
    assert.equal(a.sourceRow, 0, `${mode}: 指令式角色表无物理表头，数据行从 0 起`);
    assert.equal(a.code, 'MT-1001');
    assert.equal(a.qty, 3);
    assert.equal(a.amount, 30000);
    assert.equal(b.code, 'MT-1002');
    assert.equal(b.remark, '另加12');
    assert.equal(b.amount, 10000, `${mode}: 备注字样被算进金额`);
    assert.equal(quotation.totals().amountCents, 40000);
    const exported = quotation.exportText();
    assert.ok(exported.includes('另加12'));
    assert.ok(!/另加12.*12\.00/.test(exported));
  }
});

test('跨栏金额只在源行记账一次：格内多段落与页内续行不重复计', () => {
  const text = [
    '@@TBL id=Q2 signed',
    '@@COLS n=4',
    '@@ROLES c0=品号 c1=数量 c2=金额 c3=备注',
    `┃MT-2001┃2┃88.00┃首段${PARA_SEP}续段备注┃`,
    '@@CONT col=3',
    '再续一段仍属备注列',
    '@@PAGE',
    '┃MT-2002┃1┃12.00┃┃',
    '@@ENDTBL',
  ].join('\n');
  const table = parse(text, 'burst', 7).tables.get('Q2');
  const lines = extractLines(table);
  assert.equal(lines.length, 2);
  const first = lines.find((l) => l.code === 'MT-2001');
  assert.equal(first.amount, 8800);
  assert.equal(first.amountCount, 1);
  assert.ok(first.remark.includes('再续一段仍属备注列'));
  const quotation = buildQuotation('QT-2', [table]);
  assert.equal(quotation.totals().amountCents, 10000);
});

test('未闭合表格一律不许出正式报价，草稿可建但 issue 被拒', () => {
  const open = parse([
    '@@TBL id=OPEN',
    '@@ROLES c0=品号 c1=金额',
    '┃MT-3001┃50.00┃',
  ].join('\n')).tables.get('OPEN');
  assert.equal(tableClosed(open), false);
  const quotation = buildQuotation('QT-X', [open]);
  assert.equal(quotation.lines.length, 1);
  assert.throws(() => quotation.issue({ tableOf: () => open }), /未收口闭合/);
  assert.equal(quotation.issued, false);
});

test('问题行（坏金额/缺单位）阻塞签发，修正后放行', () => {
  const table = parse([
    '@@TBL id=Q3',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-4001┃套┃面议┃',
    '@@PAGE',
    '┃MT-4002┃┃60.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('Q3');
  const quotation = buildQuotation('QT-3', [table]);
  assert.deepEqual(quotation.lines.map((l) => l.status), ['blocked', 'blocked']);
  assert.ok(quotation.lines[0].problems.includes('bad-amount'));
  assert.ok(quotation.lines[1].problems.includes('unit-pending'));
  assert.throws(() => quotation.issue({ tableOf: () => table }), /未就绪/);
});

test('200 份盖章报价：逐行品号、数量、金额与整表解析对拍，跨栏金额一次记账', () => {
  const rng = rngFactory(20261210);
  const allTables = [];
  const expected = [];
  for (let t = 0; t < 200; t += 1) {
    const rows = [];
    const lines = [
      `@@TBL id=S${t + 1} signed`,
      '@@COLS n=6',
      '@@ROLES c0=品号 c1=单位 c2=数量 c3=单价 c4=金额 c5=备注',
    ];
    const rowCount = 5 + (t % 7);
    for (let r = 0; r < rowCount; r += 1) {
      const code = `MT-${900000 + t * 100 + r}`;
      const qty = 1 + Math.floor(rng() * 40);
      const price = 100 + ((t * 13 + r * 7) % 9000);
      const amount = qty * price;
      const remark = r % 11 === 0 ? '另加12' : (r % 17 === 0 ? `多段${PARA_SEP}备注` : '');
      const spec = r % 13 === 0 ? `"带┃伪列${r}"` : '常规';
      lines.push(`┃${code}┃件┃${qty}┃${price}.00┃${amount}.00┃${remark}┃`);
      rows.push({ code, qty, amount: amount * 100, remark });
    }
    if (t % 29 === 0) lines.splice(4, 0, '@@PAGE');
    lines.push('@@ENDTBL');
    const text = lines.join('\n');
    const whole = parse(text).tables.get(`S${t + 1}`);
    const streamed = parse(text, t % 3 === 0 ? 'bytes' : 'burst', t + 1).tables.get(`S${t + 1}`);
    allTables.push(streamed);
    expected.push({ tableId: `S${t + 1}`, rows, whole });
  }

  const quotation = buildQuotation('BATCH-200', allTables);
  let checked = 0;
  for (const exp of expected) {
    const wholeLines = extractLines(exp.whole);
    exp.rows.forEach((want, i) => {
      const sourceRow = wholeLines[i].sourceRow;
      const got = quotation.get(`${exp.tableId}#${sourceRow}`);
      assert.ok(got, `缺行 ${exp.tableId}#${sourceRow}`);
      assert.equal(got.code, want.code);
      assert.equal(got.qty, want.qty);
      assert.equal(got.amount, want.amount);
      assert.equal(got.remark, want.remark);
      assert.equal(got.amountCount, 1);
      const wholeLine = wholeLines[i];
      assert.equal(wholeLine.amount, want.amount);
      assert.equal(wholeLine.sourceRow, got.sourceRow);
      checked += 1;
    });
  }
  assert.ok(checked >= 200 * 5);
  const snapshot = quotation.issue({ tableOf: (id) => allTables.find((x) => x.id === id) });
  assert.equal(snapshot.lines.length, quotation.lines.length);
  assert.equal(snapshot.totals.amountCents, quotation.totals().amountCents);
  assert.ok(quotation.validateForIssue().length === 0);
});

test('单位续补：沿用前页单位 vs 真正换单位，待核/差额/冻结三条路径', () => {
  const text = [
    '@@TBL id=U1 signed',
    '@@COLS n=5',
    '@@ROLES c0=品号 c1=单位 c2=数量 c3=单价 c4=金额',
    '┃MT-7001 稀有材料┃千克┃10┃50.00┃500.00┃',
    '@@PAGE',
    '┃MT-7002 稀有材料┃┃10┃50.00┃500.00┃',
    '@@UNIT table=U1 col=1 row=1 unit=千克 carry',
    '┃MT-7003 换单位材料┃┃4┃200.00┃800.00┃',
    '@@ENDTBL',
  ].join('\n');
  const table = parse(text, 'bytes').tables.get('U1');

  const carryLine = extractLines(table).find((l) => l.code === 'MT-7002');
  assert.equal(carryLine.unit, '千克', 'carry 指令应让前页单位延续');
  assert.ok(['directive', 'carry-directive'].includes(carryLine.unitSource));
  assert.equal(carryLine.status, 'ready');

  const changeLine = extractLines(table).find((l) => l.code === 'MT-7003');
  assert.equal(changeLine.unit, null);
  assert.equal(changeLine.status, 'blocked');
  assert.ok(changeLine.problems.includes('unit-pending'));

  // 只把已就绪的两行加入报价，待核的 MT-7003 不进正式报价
  const quotation = buildQuotation('QT-U', [table], (l) => l.status === 'ready');
  assert.equal(quotation.lines.length, 2);
  quotation.issue({ tableOf: () => table });

  // 已签行不可改单位（MT-7001 在物理行 0）
  assert.throws(
    () => quotation.applyUnit('U1', 0, '吨'),
    /已签冻结/,
  );

  // 快照可从当时数据原样复现
  const replay = quotation.replaySigned();
  const replayed = replay.lines.find((l) => l.code === 'MT-7002');
  assert.equal(replayed.unit, '千克');
  assert.equal(replayed.amount, 50000);
  assert.equal(replayed.sourceRow, 1);
});

test('页级 carry（无 row）让整个续页沿用前页单位，缺 carry 则挂待核', () => {
  const withCarry = parse([
    '@@TBL id=C1',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-7101┃千克┃100.00┃',
    '@@PAGE',
    '┃MT-7102┃┃200.00┃',
    '@@UNIT table=C1 col=1 unit=千克 carry',
    '@@ENDTBL',
  ].join('\n')).tables.get('C1');
  const lines = extractLines(withCarry);
  assert.equal(lines[1].unit, '千克');
  assert.equal(lines[1].unitSource, 'carry-directive');

  const noCarry = parse([
    '@@TBL id=C2',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-7201┃千克┃100.00┃',
    '@@PAGE',
    '┃MT-7202┃┃200.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('C2');
  const blocked = extractLines(noCarry);
  assert.equal(blocked[1].unit, null);
  assert.ok(blocked[1].problems.includes('unit-pending'));
});

test('同页单位继承遇空白即断：紧邻行可继承，隔空白行之后不再漏给单位', () => {
  const table = parse([
    '@@TBL id=G1',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-7301┃千克┃100.00┃',
    '┃MT-7302┃┃200.00┃',
    '┃MT-7303┃┃300.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('G1');
  const lines = extractLines(table);
  assert.equal(lines[0].unit, '千克');
  assert.equal(lines[0].status, 'ready');
  assert.equal(lines[1].unit, '千克', '紧邻上一行有单位，允许继承');
  assert.equal(lines[1].unitSource, 'above');
  assert.equal(lines[2].unit, null, '隔了空白行，单位链已断，必须待核');
  assert.ok(lines[2].problems.includes('unit-pending'));
});

test('续页首行 carry 解析成功后，次行空白单位仍须独立待核（carry 不无限延续）', () => {
  const table = parse([
    '@@TBL id=G2',
    '@@ROLES c0=品号 c1=单位 c2=金额',
    '┃MT-7401┃千克┃100.00┃',
    '@@PAGE',
    '┃MT-7402┃┃200.00┃',
    '@@UNIT table=G2 col=1 unit=千克 carry',
    '┃MT-7403┃┃300.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('G2');
  const lines = extractLines(table);
  assert.equal(lines[1].unit, '千克');
  assert.equal(lines[1].status, 'ready');
  assert.equal(lines[2].unit, null);
  assert.ok(lines[2].problems.includes('unit-pending'));
});

test('未收齐单位只挂待核；后补单位走草稿修订并生成差额行，已签价可复现', () => {
  const table = parse([
    '@@TBL id=U2',
    '@@ROLES c0=品号 c1=单位 c2=数量 c3=单价 c4=金额',
    '┃MT-8001┃┃10┃50.00┃500.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('U2');

  const quotation = buildQuotation('QT-D', [table]);
  const line = quotation.lines[0];
  assert.equal(line.status, 'blocked');
  assert.throws(() => quotation.issue({ tableOf: () => table }), /未就绪/);

  // 采购员后补单位：吨换千克，数量口径变化，重算金额产生差额行
  quotation.applyUnit('U2', 0, '千克', {
    recompute: (l) => ({ amountCents: 25000, qty: 5, unitPrice: 5000 }),
  });
  assert.equal(line.unit, '千克');
  assert.equal(line.status, 'ready');
  assert.equal(line.amount, 25000);
  const diff = quotation.lines.find((l) => l.isDifference);
  assert.ok(diff);
  assert.equal(diff.amount, -25000);
  assert.equal(diff.parentId, line.id);
  assert.equal(quotation.totals().amountCents, 50000 - 25000 + (-25000));

  const snapshot = quotation.issue({ tableOf: () => table });
  const again = quotation.replaySigned();
  assert.deepEqual(again.totals, snapshot.totals);
  assert.equal(again.lines.find((l) => l.id === line.id).amount, 25000);
});

test('争议金额回溯：origin 指向当时真实单元格区间，两栏内容不串列', () => {
  const text = [
    '@@TBL id=TR signed',
    '@@ROLES c0=品号 c1=金额 c2=备注',
    '┃MT-9001┃312.00┃"备注含┃伪分隔"┃',
    '@@ENDTBL',
  ].join('\n');
  const source = text;
  const table = parse(source, 'bytes').tables.get('TR');
  const line = extractLines(table)[0];
  const slice = source.slice(
    charIndexAt(source, line.origin.start),
    charIndexAt(source, line.origin.end),
  );
  assert.ok(slice.startsWith('┃MT-9001┃'));
  assert.ok(slice.includes('312.00'));
  assert.ok(slice.includes('"备注含┃伪分隔"'));
  const parsed = splitPhysicalRow(slice.split('\n')[0]);
  assert.equal(parsed.cells.length, 3);
  assert.equal(parsed.cells[1].text, '312.00');
  assert.equal(parsed.cells[2].text, '"备注含┃伪分隔"');
  assert.equal(parsed.malformed, false);
});

function charIndexAt(text, byteOffset) {
  const enc = new TextEncoder();
  let bytes = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (bytes === byteOffset) return i;
    bytes += enc.encode(text[i]).length;
  }
  return text.length;
}

test('同表重复加入报价按源行去重，选择序号稳定', () => {
  const table = parse([
    '@@TBL id=DUP',
    '@@ROLES c0=品号 c1=金额',
    '┃MT-1001┃10.00┃',
    '┃MT-1002┃20.00┃',
    '@@ENDTBL',
  ].join('\n')).tables.get('DUP');
  const q = new Quotation('Q');
  const lines = extractLines(table);
  q.addLine(lines[0]);
  q.addLine(lines[0]);
  q.addLine(lines[1]);
  assert.equal(q.lines.length, 2);
  assert.deepEqual(q.lines.map((l) => l.selectionSeq), [0, 1]);
});
