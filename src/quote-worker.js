import { parentPort } from 'node:worker_threads';
import { TableParser } from './parser.js';
import { extractLines, tableClosed } from './quotation.js';

parentPort.on('message', (task) => {
  try {
    const parser = new TableParser();
    parser.write(task.text);
    parser.flush();
    const tables = [...parser.tables.values()];
    const quotations = tables.map((table) => {
      const lines = extractLines(table);
      return {
        tableId: table.id,
        closed: tableClosed(table),
        rowCount: table.rows.length,
        lines: lines.map((l) => ({
          id: l.id,
          sourceRow: l.sourceRow,
          code: l.code,
          qty: l.qty,
          unit: l.unit,
          amount: l.amount,
          remark: l.remark,
          status: l.status,
          problems: l.problems,
          origin: l.origin,
          rawCells: l.rawCells,
        })),
      };
    });
    parentPort.postMessage({ id: task.id, ok: true, quotations, errorCount: parser.errors.length });
  } catch (err) {
    parentPort.postMessage({ id: task.id, ok: false, error: String(err && err.stack || err) });
  }
});
