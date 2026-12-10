import { WorkerPool } from './pool.js';
import { mulberry32 } from './generator.js';
import { PARA_SEP } from './format.js';

// 50 张各 1000 行的采购附表：含引号内伪分隔符、跨页、撤列与“另加12”备注。
export function renderProcurementTable(seed, rows = 1000) {
  const rng = mulberry32(seed);
  const lines = [
    `@@TBL id=P${seed} signed`,
    '@@COLS n=8',
    '┃品号┃品名┃规格┃单位┃数量┃单价┃金额┃备注┃',
  ];
  for (let r = 0; r < rows; r += 1) {
    if (r === 400) lines.push('@@PAGE');
    const code = `MT-${100000 + seed * 10000 + r}`;
    const name = rng() < 0.5 ? '横梁构件' : '锚栓套件';
    const spec = rng() < 0.08 ? `"规格带┃伪分隔${r}"` : `规格${(seed + r) % 97}`;
    const unit = r < 3 ? '套' : '件';
    const qty = 1 + (r % 50);
    const unitPrice = 1250 + ((r * 37) % 8800);
    const amount = qty * unitPrice;
    const remark = r % 23 === 0 ? '另加12' : (r % 41 === 0 ? `复核${PARA_SEP}双段` : '');
    lines.push(`┃${code}┃${name}┃${spec}┃${unit}┃${qty}┃${unitPrice}.00┃${amount}.00┃${remark}┃`);
    if (r === 400) lines.push(`@@UNIT table=P${seed} col=3 unit=件 carry`);
  }
  lines.push('@@ENDTBL');
  return lines.join('\n');
}

export function makeBatch(count = 50, rows = 1000) {
  const texts = [];
  for (let i = 0; i < count; i += 1) texts.push(renderProcurementTable(i + 1, rows));
  return texts;
}

export async function runQuoteBatch({ count = 50, rows = 1000, workers = 4 } = {}) {
  const texts = makeBatch(count, rows);
  const pool = new WorkerPool(workers);
  if (global.gc) global.gc();
  const t0 = process.hrtime.bigint();
  const results = await pool.map(texts);
  const t1 = process.hrtime.bigint();
  await pool.destroy();

  const totalLines = results.reduce((n, r) => n + r.quotations.reduce((m, q) => m + q.lines.length, 0), 0);
  return {
    elapsedMs: Number(t1 - t0) / 1e6,
    tables: results.length,
    totalLines,
    allClosed: results.every((r) => r.quotations.every((q) => q.closed)),
    results,
  };
}
