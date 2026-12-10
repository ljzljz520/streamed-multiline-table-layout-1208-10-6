import test from 'node:test';
import assert from 'node:assert/strict';
import { runBenchmark } from '../src/benchmark.js';

const enabled = typeof global.gc === 'function' && process.env.PERF_PIN === '1';

test('100 MiB 表稿：双核 7 秒内、临时常驻增量 < 48 MiB', { timeout: 60000, skip: enabled ? false : '使用 npm run bench（taskset 双核 + --expose-gc）执行' }, () => {
  const runs = [runBenchmark(), runBenchmark()];
  const best = runs.reduce((a, b) => (a.elapsedMs < b.elapsedMs ? a : b));

  for (const run of runs) {
    console.log(
      `输入 ${run.inputMiB.toFixed(1)} MiB | 表 ${run.tables} | 行 ${run.rows} | ` +
      `${run.elapsedMs.toFixed(0)} ms | 常驻增量 ${run.retainedMiB.toFixed(1)} MiB`,
    );
  }

  assert.ok(best.inputMiB >= 99.5, `输入仅 ${best.inputMiB.toFixed(2)} MiB，未达 100 MiB`);
  assert.ok(best.elapsedMs <= 7000, `解析耗时 ${best.elapsedMs.toFixed(0)} ms 超过 7000 ms`);
  assert.ok(best.retainedMiB <= 48, `临时常驻增量 ${best.retainedMiB.toFixed(1)} MiB 超过 48 MiB`);
  assert.ok(best.rows > 0);
});
