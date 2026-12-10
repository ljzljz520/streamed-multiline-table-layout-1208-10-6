export const DIRECTIVE_PREFIX = '@@';
export const TBL = '@@TBL';
export const COLS = '@@COLS';
export const PAGE = '@@PAGE';
export const ENDTBL = '@@ENDTBL';
export const CORR_WITHDRAW = '@@CORR WITHDRAW-COL';
export const CELL_SEP = '┃';

export const PARA_SEP = ' ';
export const MISSING = Symbol.for('schedule.missing');
export const EMPTY = '';

const MATERIAL_RE = /[A-Z]{2,4}[-‑–]\d{2,6}/g;

export function findMaterials(text) {
  if (!text) return [];
  const hits = text.match(MATERIAL_RE);
  return hits ? [...new Set(hits)] : [];
}

export function isDirective(line) {
  return line.startsWith(DIRECTIVE_PREFIX);
}

export function splitPhysicalRow(line) {
  if (!line.startsWith(CELL_SEP)) return null;
  const body = line.endsWith(CELL_SEP) ? line.slice(1, -1) : line.slice(1);
  const cells = body.split(CELL_SEP);
  return cells.map((text) => ({
    kind: text === '' ? 'empty' : 'filled',
    paragraphs: text === '' ? [] : text.split(PARA_SEP),
    text,
  }));
}
