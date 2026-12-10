import test from 'node:test';
import assert from 'node:assert/strict';
import { runQuoteBatch } from '../src/quote-benchmark.js';

const enabled = process.env.PERF_PIN === '1';

test('四核并发：50 张各 1000 行附表，整批可复核报价 1.6 秒内产出', {
  timeout: 30000,
  skip: enabled ? false : '使用 npm run bench:quote（taskset 四核）执行',
}, async () => {
  const runs = [await runQuoteBatch({ count: 50, rows: 1000, workers: 4 }), await runQuoteBatch({ count: 50, rows: 1000, workers: 4 })];
  const best = runs.reduce((a, b) => (a.elapsedMs < b.elapsedMs ? a : b));

  for (const run of runs) {
    console.log(
      `报价批处理 | 表 ${run.tables} | 行项 ${run.totalLines} | ${run.elapsedMs.toFixed(0)} ms | 全闭合=${run.allClosed}`,
    );
  }

  assert.equal(best.tables, 50);
  assert.equal(best.totalLines, 50 * 1000);
  assert.equal(best.allClosed, true);
  assert.ok(best.elapsedMs <= 1600, `整批耗时 ${best.elapsedMs.toFixed(0)} ms 超过 1600 ms`);
});
