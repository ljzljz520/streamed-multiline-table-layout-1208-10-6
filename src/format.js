export const DIRECTIVE_PREFIX = '@@';
export const TBL = '@@TBL';
export const COLS = '@@COLS';
export const PAGE = '@@PAGE';
export const ENDTBL = '@@ENDTBL';
export const CORR_WITHDRAW = '@@CORR WITHDRAW-COL';
export const ROLES = '@@ROLES';
export const UNIT = '@@UNIT';
export const CONT = '@@CONT';
export const CELL_SEP = '┃';
export const QUOTE = '"';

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

const ROLE_KEYWORDS = {
  code: ['品号', '材料号', '物料号', '编号'],
  name: ['品名', '名称', '材料名称', '物料名称'],
  spec: ['规格', '型号'],
  unit: ['单位', '计量单位'],
  qty: ['数量'],
  price: ['单价'],
  amount: ['金额', '总价', '合计金额'],
  remark: ['备注', '说明'],
};

export function inferRole(headerText) {
  const compact = String(headerText || '').replace(/\s+/g, '');
  for (const [role, words] of Object.entries(ROLE_KEYWORDS)) {
    if (words.some((w) => compact.includes(w))) return role;
  }
  return null;
}

export function parseRoleMap(values) {
  const map = new Map();
  for (const [key, value] of Object.entries(values)) {
    const m = /^c(\d+)$/.exec(key);
    if (!m) continue;
    const role = inferRole(value);
    if (role) map.set(Number(m[1]), role);
  }
  return map;
}

// 引号感知切分：引号内的 ┃ 是单元格文字，绝不当列分隔符。
export function splitPhysicalRow(line) {
  if (!line.startsWith(CELL_SEP)) return null;
  const body = line.endsWith(CELL_SEP) ? line.slice(1, -1) : line.slice(1);
  const cells = [];
  let buf = '';
  let quoted = false;
  let malformed = false;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === QUOTE) {
      quoted = !quoted;
      buf += ch;
      continue;
    }
    if (ch === CELL_SEP && !quoted) {
      cells.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (quoted) malformed = true;
  cells.push(buf);

  return {
    malformed,
    cells: cells.map((text) => ({
      kind: text === '' ? 'empty' : 'filled',
      paragraphs: text === '' ? [] : text.split(PARA_SEP),
      text,
    })),
  };
}
