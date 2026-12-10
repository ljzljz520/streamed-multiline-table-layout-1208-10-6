import { TableParser } from './parser.js';
import { CELL_SEP, PARA_SEP, findMaterials } from './format.js';
import { mulberry32 } from './generator.js';

const TARGET_BYTES = 100 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
const encoder = new TextEncoder();

function makeBenchRow(rng, r, cols) {
  const parts = [];
  for (let c = 0; c < cols; c += 1) {
    const roll = rng();
    if (roll < 0.04) {
      parts.push('');
    } else if (roll < 0.08) {
      parts.push(`腹板构件${r % 97}${PARA_SEP}复核段落${c}`);
    } else if (r % 197 === 0 && c === 0) {
      parts.push(`MT-${700000 + r}`);
    } else {
      parts.push(`编号${r}-${c}-规格${(r * 31 + c * 17) % 9973}`);
    }
  }
  return CELL_SEP + parts.join(CELL_SEP) + CELL_SEP;
}

export function createBenchmarkStream({ targetBytes = TARGET_BYTES, cols = 8, rowsPerTable = 20000 } = {}) {
  const rng = mulberry32(424242);
  let emitted = 0;
  let rowIndex = 0;
  let tableIndex = 0;
  let rowsInTable = 0;
  let finished = false;

  return {
    targetBytes,
    next() {
      if (finished) return { done: true, value: null, bytes: 0 };
      const parts = [];
      let bytes = 0;

      const append = (line) => {
        const lineBytes = encoder.encode(line).length + 1;
        parts.push(line);
        bytes += lineBytes;
        emitted += lineBytes;
      };

      while (bytes < CHUNK_BYTES && emitted < targetBytes) {
        if (rowsInTable === 0) {
          tableIndex += 1;
          append(`@@TBL id=B${tableIndex}`);
          append(`@@COLS n=${cols}`);
        }
        append(makeBenchRow(rng, rowIndex, cols));
        rowIndex += 1;
        rowsInTable += 1;
        if (rowsInTable >= rowsPerTable || emitted >= targetBytes) {
          append('@@ENDTBL');
          rowsInTable = 0;
        }
      }

      if (emitted >= targetBytes) finished = true;
      const value = parts.join('\n') + '\n';
      return { done: false, value, bytes: encoder.encode(value).length };
    },
  };
}

export function runBenchmark() {
  const stream = createBenchmarkStream();
  let rows = 0;
  let tablesStarted = 0;
  let materialHits = 0;
  const parser = new TableParser({
    sink: true,
    onEvent(event) {
      if (event.type === 'row') {
        rows += 1;
        for (const cell of event.row.cells) {
          if (cell.text.length > 3 && cell.text.charCodeAt(0) === 77 && cell.text[1] === 'T') {
            materialHits += findMaterials(cell.text).length;
          }
        }
      }
      if (event.type === 'tableStart') tablesStarted += 1;
    },
  });

  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = process.hrtime.bigint();
  let total = 0;
  for (;;) {
    const part = stream.next();
    if (part.done) break;
    parser.write(part.value);
    total += part.bytes;
  }
  parser.flush();
  const t1 = process.hrtime.bigint();
  const heapAfter = process.memoryUsage().heapUsed;

  return {
    inputBytes: total,
    inputMiB: total / 1024 / 1024,
    elapsedMs: Number(t1 - t0) / 1e6,
    tables: tablesStarted,
    rows,
    materialHits,
    retainedMiB: Math.max(0, (heapAfter - heapBefore) / 1024 / 1024),
  };
}
