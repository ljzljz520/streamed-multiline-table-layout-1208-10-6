import { CELL_SEP, PARA_SEP, MISSING } from './format.js';

export function withdrawnIndices(table) {
  const seen = new Set();
  const order = [];
  for (const c of table.corrections) {
    if (c.kind !== 'withdraw-col') continue;
    if (!Number.isInteger(c.col) || c.col < 0) continue;
    if (!seen.has(c.col)) {
      seen.add(c.col);
      order.push(c.col);
    }
  }
  return order;
}

export function activeCols(table) {
  if (table.declaredCols !== null) return table.declaredCols;
  let max = 0;
  for (const row of table.rows) max = Math.max(max, row.cells.length);
  return max;
}

export function cellParagraphs(cell) {
  if (cell.kind === 'empty') return [];
  return cell.text.split(PARA_SEP).filter((p) => p !== '');
}

export function effectiveGrid(table) {
  const width = activeCols(table);
  const withdrawn = new Set(withdrawnIndices(table));
  return table.rows.map((row) => {
    const logical = [];
    for (let i = 0; i < width; i += 1) {
      const cell = row.cells[i];
      if (!cell) {
        logical.push({ status: MISSING, paragraphs: [], originalIndex: i });
      } else if (cell.kind === 'empty') {
        logical.push({ status: 'empty', paragraphs: [], originalIndex: i });
      } else {
        logical.push({ status: 'filled', paragraphs: cellParagraphs(cell), originalIndex: i });
      }
    }
    return {
      row,
      cells: logical.filter((entry) => !withdrawn.has(entry.originalIndex)),
    };
  });
}

export function visibleCols(table) {
  const width = activeCols(table);
  const withdrawn = new Set(withdrawnIndices(table));
  const indices = [];
  for (let i = 0; i < width; i += 1) {
    if (!withdrawn.has(i)) indices.push(i);
  }
  return indices;
}

export function serializeUnsigned(table) {
  const grid = effectiveGrid(table);
  return grid.map(({ cells }) => {
    const parts = cells.map((entry) => {
      if (entry.status === MISSING) return `<MISSING:col=${entry.originalIndex + 1}>`;
      return entry.paragraphs.join(PARA_SEP);
    });
    return CELL_SEP + parts.join(CELL_SEP) + CELL_SEP;
  }).join('\n');
}
