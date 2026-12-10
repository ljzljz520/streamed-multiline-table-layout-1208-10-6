import { findMaterials, inferRole, PARA_SEP } from './format.js';
import { withdrawnIndices, cellParagraphs } from './corrections.js';

// 金额只认真实数字；“另加12”这类备注字样永远不会被当成费用。
export function parseAmount(text) {
  if (text == null) return null;
  const s = String(text).trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [whole, frac = ''] = body.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  return neg ? -cents : cents;
}

export function formatAmount(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function readRoleMap(table, infer = true) {
  if (table.roleMap && table.roleMap.size > 0) {
    if (table.headerRowIndex === 0 && table.rows[0] && !looksLikeHeader(table.rows[0], table.roleMap)) {
      table.headerRowIndex = null;
    }
    return new Map(table.roleMap);
  }
  const map = new Map();
  if (!infer || !table.rows || table.rows.length === 0) return map;
  const header = table.rows[0];
  header.cells.forEach((cell, col) => {
    if (cell.kind === 'empty') return;
    const role = inferRole(cell.text);
    if (role) map.set(col, role);
  });
  if (map.size >= 2 && roleCol(map, 'code') !== null && (roleCol(map, 'amount') !== null || roleCol(map, 'qty') !== null)) {
    table.headerRowIndex = 0;
    table._inferredRoleMap = map;
    return map;
  }
  return new Map();
}

export function isQuotable(table) {
  if (!table.rows) return false;
  const map = readRoleMap(table);
  return roleCol(map, 'code') !== null && roleCol(map, 'amount') !== null;
}

function roleCol(map, role) {
  for (const [col, r] of map) if (r === role) return col;
  return null;
}

function looksLikeHeader(row, roleMap) {
  for (const [col, role] of roleMap) {
    const cell = row.cells[col];
    if (cell && cell.kind === 'filled' && inferRole(cell.text) !== role) return false;
  }
  return true;
}

function cellText(table, row, col) {
  const cell = row.cells[col];
  if (!cell || cell.kind === 'empty') return '';
  return cellParagraphs(cell).join(PARA_SEP);
}

function pageIndexAt(table, rowIndex) {
  const row = table.rows[rowIndex];
  let page = 0;
  for (const pos of table.breaks || []) {
    if (row.start >= pos) page += 1;
    else break;
  }
  return page;
}

function breakRowIndex(table, page) {
  if (page === 0) return 0;
  const pos = table.breaks[page - 1];
  for (const row of table.rows) {
    if (row.start >= pos) return row.index;
  }
  return table.rows.length;
}

// 单位解析：
// 1) 行级 @@UNIT 精确命中；2) 本行自有单位；
// 3) 同页仅向“紧邻上一行”继承，遇空白即断（不跨行漏给后续行）；
// 4) 跨页首行只接受显式页级 carry（无 row）沿用前页单位。
export function resolveUnit(table, rowIndex, unitCol) {
  if (unitCol === null) return { unit: null, source: 'none' };

  for (const d of table.unitDirectives || []) {
    if (d.col !== unitCol) continue;
    if (d.row === rowIndex) return { unit: d.unit, source: 'directive', directive: d };
  }

  const self = cellText(table, table.rows[rowIndex], unitCol);
  if (self !== '') return { unit: self, source: 'self' };

  const page = pageIndexAt(table, rowIndex);
  const floor = page === 0 ? 0 : breakRowIndex(table, page);
  const headerIndex = table.headerRowIndex ?? null;

  if (page > 0 && rowIndex === floor) {
    const carry = (table.unitDirectives || []).find(
      (d) => d.col === unitCol && d.carry && d.row === null && directivePage(table, d) === page,
    );
    if (carry) {
      let rr = floor - 1;
      while (rr >= 0) {
        if (rr !== headerIndex) {
          const text = cellText(table, table.rows[rr], unitCol);
          if (text !== '') return { unit: text, source: 'carry-directive' };
        }
        rr -= 1;
      }
    }
    return { unit: null, source: 'unresolved' };
  }

  const above = rowIndex - 1;
  if (above >= floor && above !== headerIndex) {
    const text = cellText(table, table.rows[above], unitCol);
    if (text !== '') return { unit: text, source: 'above' };
  }
  return { unit: null, source: 'unresolved' };
}

function directiveRow(table, d) {
  for (let i = 0; i < table.rows.length; i += 1) {
    if (table.rows[i].start >= d.position) return i;
  }
  return table.rows.length - 1;
}

function directivePage(table, d) {
  let page = 0;
  for (const pos of table.breaks || []) {
    if (d.position >= pos) page += 1;
    else break;
  }
  return page;
}

export function extractLines(table) {
  const map = readRoleMap(table);
  if (map.size === 0 || roleCol(map, 'code') === null || roleCol(map, 'amount') === null) return [];
  const codeCol = roleCol(map, 'code');
  const amountCol = roleCol(map, 'amount');
  const qtyCol = roleCol(map, 'qty');
  const priceCol = roleCol(map, 'price');
  const unitCol = roleCol(map, 'unit');
  const remarkCol = roleCol(map, 'remark');
  const nameCol = roleCol(map, 'name');
  const specCol = roleCol(map, 'spec');
  const withdrawn = new Set(withdrawnIndices(table));
  const headerIndex = table.headerRowIndex ?? null;

  const lines = [];
  table.rows.forEach((row, rowIndex) => {
    if (headerIndex !== null && rowIndex === headerIndex) return;
    const codeCell = row.cells[codeCol];
    if (!codeCell || codeCell.kind === 'empty') return;
    const codeText = cellText(table, row, codeCol);
    const codes = findMaterials(codeText);
    if (codes.length !== 1) return;

    const problems = [];
    const rawCells = {};
    const grab = (col, key) => {
      if (col === null) return '';
      if (withdrawn.has(col)) problems.push(`role-col-${key}-withdrawn`);
      const text = cellText(table, row, col);
      rawCells[key] = text;
      return text;
    };

    const code = codes[0];
    const name = grab(nameCol, 'name');
    const spec = grab(specCol, 'spec');
    const qtyText = grab(qtyCol, 'qty');
    const priceText = grab(priceCol, 'price');
    const amountText = grab(amountCol, 'amount');
    const remark = grab(remarkCol, 'remark');

    const qty = qtyText === '' ? null : Number(qtyText.replace(/,/g, ''));
    if (qtyCol !== null && (qtyText === '' || !Number.isFinite(qty))) problems.push('bad-qty');
    const unitPrice = parseAmount(priceText);
    if (priceCol !== null && priceText !== '' && unitPrice === null) problems.push('bad-price');
    const amount = parseAmount(amountText);
    if (amount === null) problems.push('bad-amount');

    const unitInfo = unitCol === null ? { unit: null, source: 'none' } : resolveUnit(table, rowIndex, unitCol);
    if (unitCol !== null) {
      const unitCell = row.cells[unitCol];
      const blankHere = !unitCell || unitCell.kind === 'empty';
      if (!unitInfo.unit && blankHere) problems.push('unit-pending');
    }

    lines.push({
      id: `${table.id}#${rowIndex}`,
      tableId: table.id,
      sourceRow: rowIndex,
      origin: { start: row.start, end: row.spanEnd },
      code,
      name,
      spec,
      unit: unitInfo.unit,
      unitSource: unitInfo.source,
      qty: Number.isFinite(qty) ? qty : null,
      unitPrice,
      amount,
      amountCount: amount === null ? 0 : 1,
      remark,
      rawCells,
      problems,
      status: problems.length ? 'blocked' : 'ready',
      provisionalUnit: unitInfo.unit,
    });
  });
  return lines;
}

export function tableClosed(table) {
  return table.closed !== false && (table.errors || []).filter((e) => /missing @@ENDTBL/.test(e.message)).length === 0;
}

export class Quotation {
  constructor(id) {
    this.id = id;
    this.lines = [];
    this._index = new Map();
    this.issuedAt = null;
    this.issued = false;
    this.snapshot = null;
  }

  addLine(line) {
    if (this._index.has(line.id)) return this._index.get(line.id);
    const entry = { ...line, selectionSeq: this.lines.length, signState: 'draft' };
    this.lines.push(entry);
    this._index.set(entry.id, entry);
    return entry;
  }

  get(id) {
    return this._index.get(id);
  }

  totals() {
    const active = this.lines.filter((l) => l.signState !== 'void');
    return {
      count: active.length,
      amountCents: active.reduce((sum, l) => sum + (l.amount || 0), 0),
    };
  }

  validateForIssue() {
    const errors = [];
    const tables = new Map();
    for (const line of this.lines) {
      if (line.signState === 'void') continue;
      if (!tables.has(line.tableId)) tables.set(line.tableId, line._table || null);
      if (line.status !== 'ready') errors.push(`行 ${line.id} 未就绪：${line.problems.join('、')}`);
    }
    for (const [tableId, table] of tables) {
      if (table && !tableClosed(table)) errors.push(`表 ${tableId} 未收口闭合，禁止出正式报价`);
    }
    return errors;
  }

  issue({ at = Date.now(), tableOf = null } = {}) {
    for (const line of this.lines) {
      if (tableOf) line._table = tableOf(line.tableId);
    }
    const errors = this.validateForIssue();
    if (errors.length) {
      const err = new Error(`报价单 ${this.id} 签发被拒：\n- ${errors.join('\n- ')}`);
      err.errors = errors;
      throw err;
    }
    this.issued = true;
    this.issuedAt = at;
    this.snapshot = JSON.parse(JSON.stringify({
      id: this.id,
      issuedAt: at,
      totals: this.totals(),
      lines: this.lines.map(({ _table, ...rest }) => rest),
    }));
    for (const line of this.lines) line.signState = 'signed';
    return this.snapshot;
  }

  // 已签行冻结；单位续补只能改待核草稿或新增差额行。
  applyUnit(tableId, sourceRow, unit, { at = Date.now(), recompute = null } = {}) {
    const target = this.lines.find((l) => l.tableId === tableId && l.sourceRow === sourceRow);
    if (!target) throw new Error(`报价单中找不到行 ${tableId}#${sourceRow}`);
    if (target.signState === 'signed') {
      throw new Error(`行 ${target.id} 已签冻结，单位不可改，只能新增差额行`);
    }
    if (this.issued) throw new Error('报价单已签发，单位续补只能基于草稿/差额修订');
    const before = target.amount;
    target.unit = unit;
    target.unitSource = 'supplement';
    target.provisionalUnit = target.provisionalUnit || unit;
    if (recompute) {
      const next = recompute(target);
      if (next && Number.isInteger(next.amountCents)) {
        const delta = next.amountCents - before;
        target.amount = next.amountCents;
        target.qty = next.qty ?? target.qty;
        target.unitPrice = next.unitPrice ?? target.unitPrice;
        target.problems = target.problems.filter((p) => p !== 'unit-pending');
        if (!target.problems.length) target.status = 'ready';
        if (delta !== 0) {
          const diff = {
            ...target,
            id: `${target.id}~diff${this.lines.filter((l) => l.id.startsWith(target.id)).length}`,
            selectionSeq: this.lines.length,
            signState: 'draft',
            amount: delta,
            amountCount: 1,
            remark: `单位修订差额（${target.provisionalUnit} → ${unit}）`,
            isDifference: true,
            parentId: target.id,
          };
          this.lines.push(diff);
          this._index.set(diff.id, diff);
        }
      }
    } else {
      target.problems = target.problems.filter((p) => p !== 'unit-pending');
      if (!target.problems.length) target.status = 'ready';
    }
    return target;
  }

  replaySigned() {
    if (!this.snapshot) throw new Error('报价单尚未签发，无可复现快照');
    return JSON.parse(JSON.stringify(this.snapshot));
  }

  exportText() {
    const head = [
      `报价单 ${this.id}${this.issued ? ` · 已签发 @${this.issuedAt}` : ' · 草稿'}`,
      '┃源表┃源行┃品号┃品名┃规格┃单位┃数量┃单价┃金额┃备注┃',
    ];
    const body = this.lines.map((l) => '┃' + [
      l.tableId,
      l.sourceRow + 1,
      l.code,
      l.name,
      l.spec,
      l.unit ?? '',
      l.qty ?? '',
      l.unitPrice === null || l.unitPrice === undefined ? '' : formatAmount(l.unitPrice),
      formatAmount(l.amount || 0),
      l.remark || '',
    ].join('┃') + '┃');
    const totals = this.totals();
    return [...head, ...body, `合计 ${totals.count} 行 · ${formatAmount(totals.amountCents)}`].join('\n');
  }
}

export function buildQuotation(id, tables, predicate = () => true) {
  const quotation = new Quotation(id);
  for (const table of tables) {
    if (!isQuotable(table)) continue;
    for (const line of extractLines(table)) {
      if (predicate(line)) {
        const entry = quotation.addLine(line);
        entry._table = table;
      }
    }
  }
  return quotation;
}
