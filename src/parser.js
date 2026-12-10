import {
  TBL, COLS, PAGE, ENDTBL, CORR_WITHDRAW, ROLES, UNIT, CONT, CELL_SEP, PARA_SEP,
  isDirective, splitPhysicalRow, parseRoleMap,
} from './format.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function parseTokens(line) {
  const parts = line.split(/\s+/);
  const out = { head: parts[0], flags: new Set(), values: {} };
  for (const part of parts.slice(1)) {
    const eq = part.indexOf('=');
    if (eq === -1) out.flags.add(part);
    else out.values[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

export class TableParser {
  constructor({ onEvent = () => {}, sink = false } = {}) {
    this.onEvent = onEvent;
    this.sink = sink;
    this.buffer = '';
    this.pendingCR = false;
    this.charOffset = 0;
    this.byteOffset = 0;
    this.currentTable = null;
    this.currentCell = null;
    this.currentRow = null;
    this.tables = new Map();
    this.bodyParagraphs = [];
    this.errors = [];
  }

  write(chunk) {
    if (!chunk) return;
    let text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (this.pendingCR) {
      if (text[0] === '\n') text = text.slice(1);
      this.pendingCR = false;
    }
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (text.endsWith('\r')) {
      this.pendingCR = true;
      text = text.slice(0, -1);
    }
    this.buffer += text;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      this._consume(line);
      this.charOffset += line.length + 1;
      this.byteOffset += encoder.encode(line).length + 1;
    }
  }

  flush() {
    if (this.pendingCR) {
      this.buffer += '\n';
      this.pendingCR = false;
    }
    if (this.buffer.length > 0) {
      const line = this.buffer;
      this.buffer = '';
      this._consume(line);
      this.charOffset += line.length;
      this.byteOffset += encoder.encode(line).length;
    }
    if (this.currentTable) {
      this._error(
        `table ${this.currentTable.id} missing ${ENDTBL}`,
        this.byteOffset,
        this.currentTable,
      );
      this.currentTable.closed = false;
      this.currentTable.end = this.byteOffset;
      this._emit({ type: 'tableEnd', table: this.currentTable, position: this.byteOffset });
      this.currentTable = null;
    }
    this._flushBody();
  }

  _emit(event) {
    this.onEvent(event);
  }

  _error(message, position, table = this.currentTable, extra = {}) {
    const event = { type: 'error', message, position, ...extra };
    if (table) table.errors.push(event);
    this.errors.push(event);
    this._emit(event);
  }

  _flushBody() {
    if (this.bodyParagraphs.length > 0) {
      const paragraphs = this.bodyParagraphs;
      this._emit({ type: 'para', paragraphs, start: this._paraStart, end: this.byteOffset });
      this.bodyParagraphs = [];
      this._paraStart = undefined;
    }
  }

  _consume(line) {
    const start = this.byteOffset;
    const table = this.currentTable;

    if (line.startsWith(TBL)) {
      this._flushBody();
      const tokens = parseTokens(line);
      const id = tokens.values.id || `T${this.tables.size + 1}`;
      const node = {
        id,
        signed: tokens.flags.has('signed'),
        declaredCols: null,
        colsDeclaredLate: false,
        roleMap: new Map(),
        rolesDeclaredLate: false,
        headerRowIndex: null,
        unitDirectives: [],
        rows: this.sink ? null : [],
        breaks: [],
        corrections: [],
        preamble: [],
        errors: [],
        closed: true,
        start,
        end: null,
      };
      this.tables.set(id, node);
      this.currentTable = node;
      this.currentCell = null;
      this.currentRow = null;
      this._emit({ type: 'tableStart', table: node, position: start });
      return;
    }

    if (line.startsWith(ENDTBL)) {
      if (!table) {
        this._error(`${ENDTBL} outside a table`, start, null, { line });
        return;
      }
      table.closed = true;
      table.end = start;
      this._emit({ type: 'tableEnd', table, position: start });
      if (this.sink) {
        this.tables.set(table.id, {
          id: table.id,
          signed: table.signed,
          rows: null,
          corrections: table.corrections,
          breaks: table.breaks,
          closed: table.closed,
          errors: table.errors,
          roleMap: table.roleMap,
          unitDirectives: table.unitDirectives,
          headerRowIndex: table.headerRowIndex,
        });
      }
      this.currentTable = null;
      this.currentCell = null;
      this.currentRow = null;
      return;
    }

    if (line.startsWith(ROLES)) {
      if (!table) {
        this._error(`${ROLES} outside a table`, start, null, { line });
        return;
      }
      const map = parseRoleMap(parseTokens(line).values);
      if (map.size === 0) {
        this._error(`invalid role declaration: ${line}`, start, table, { line });
        return;
      }
      const hadRows = (table._rowCount || (table.rows ? table.rows.length : 0)) > 0;
      if (table.roleMap.size > 0 || hadRows) table.rolesDeclaredLate = true;
      for (const [col, role] of map) table.roleMap.set(col, role);
      this._emit({ type: 'roles', table, roleMap: table.roleMap, position: start });
      return;
    }

    if (line.startsWith(UNIT)) {
      this._flushBody();
      const tokens = parseTokens(line);
      const id = tokens.values.table;
      const target = id ? this.tables.get(id) : table;
      if (!target) {
        this._error(`unit directive for unknown table ${id || ''}`, start, null, { line });
        return;
      }
      const col = Number(tokens.values.col);
      const unitValue = tokens.values.unit;
      const row = tokens.values.row === undefined ? null : Number(tokens.values.row);
      if (!Number.isInteger(col) || col < 0 || !unitValue || (tokens.values.row !== undefined && !Number.isInteger(row))) {
        this._error(`invalid unit directive: ${line}`, start, target, { line });
        return;
      }
      const directive = {
        kind: 'unit',
        tableId: target.id,
        col,
        unit: unitValue,
        row,
        carry: tokens.flags.has('carry'),
        position: start,
        rawLine: line,
      };
      target.unitDirectives.push(directive);
      this._emit({ type: 'unitDirective', table: target, directive, rawLine: line, position: start });
      return;
    }

    if (line.startsWith(CONT)) {
      if (!table || !this.currentRow) {
        this._error(`${CONT} outside a physical row`, start, table, { line });
        return;
      }
      const tokens = parseTokens(line);
      const col = Number(tokens.values.col);
      if (!Number.isInteger(col) || col < 0 || col >= this.currentRow.cells.length) {
        this._error(`invalid continuation target: ${line}`, start, table, { line });
        return;
      }
      this.currentCell = this.currentRow.cells[col];
      this._emit({ type: 'continuation', table, line, position: start });
      return;
    }

    if (line.startsWith(COLS)) {
      if (!table) {
        this._error(`${COLS} outside a table`, start, null, { line });
        return;
      }
      const count = Number(parseTokens(line).values.n);
      if (!Number.isInteger(count) || count < 1) {
        this._error(`invalid column count: ${line}`, start, table, { line });
        return;
      }
      table.declaredCols = count;
      table.colsDeclaredLate = (table._rowCount || (table.rows ? table.rows.length : 0)) > 0;
      this._emit({ type: 'cols', table, count, position: start });
      return;
    }

    if (line.startsWith(PAGE)) {
      if (!table) {
        this._error(`${PAGE} outside a table`, start, null, { line });
        return;
      }
      table.breaks.push(start);
      this._emit({ type: 'pageBreak', table, position: start });
      return;
    }

    if (line.startsWith(CORR_WITHDRAW)) {
      this._flushBody();
      const tokens = parseTokens(line);
      const id = tokens.values.table;
      const target = this.tables.get(id);
      if (!target) {
        this._error(`correction for unknown table ${id}`, start, null, { line });
        return;
      }
      const directive = {
        kind: 'withdraw-col',
        tableId: id,
        col: Number(tokens.values.col),
        position: start,
        rawLine: line,
      };
      target.corrections.push(directive);
      this._emit({ type: 'correction', table: target, directive, rawLine: line, position: start });
      return;
    }

    if (isDirective(line)) {
      this._error(`unknown directive: ${line}`, start, table, { line });
      return;
    }

    if (line.startsWith(CELL_SEP)) {
      if (!table) {
        this._error('physical row outside a table', start, null, { line });
        return;
      }
      const parsed = splitPhysicalRow(line);
      if (parsed.malformed) {
        this._error(`unclosed quote in physical row: ${line}`, start, table, { line });
      }
      const row = {
        index: this.sink ? table._rowCount : table.rows.length,
        tableId: table.id,
        cells: parsed.cells.map((cell) => ({ text: cell.text, kind: cell.kind })),
        malformed: parsed.malformed,
        sourceText: this.sink ? undefined : line,
        start,
        end: start + encoder.encode(line).length,
        spanEnd: start + encoder.encode(line).length,
      };
      if (this.sink) {
        table._rowCount = (table._rowCount || 0) + 1;
      } else {
        table.rows.push(row);
      }
      this.currentCell = row.cells[0];
      this.currentRow = row;
      this._emit({ type: 'row', table, row, position: start });
      return;
    }

    if (line === '') {
      if (table) {
        if (this.currentRow) {
          this.currentCell.text += PARA_SEP;
          this.currentCell.kind = 'filled';
          this.currentRow.spanEnd = start;
        } else {
          table.preamble.push('');
        }
      } else {
        this._flushBody();
      }
      return;
    }

    if (table) {
      if (this.currentRow) {
        const cell = this.currentCell;
        cell.text = cell.text === '' || cell.text === PARA_SEP
          ? cell.text + line
          : cell.text + PARA_SEP + line;
        cell.kind = 'filled';
        this.currentRow.spanEnd = start + encoder.encode(line).length;
      } else {
        table.preamble.push(line);
      }
      this._emit({ type: 'continuation', table, line, position: start });
      return;
    }

    if (this.bodyParagraphs.length === 0) this._paraStart = start;
    this.bodyParagraphs.push(line);
  }
}

export function buildDocument(feed) {
  const nodes = [];
  const parser = new TableParser({
    onEvent(event) {
      switch (event.type) {
        case 'para':
          nodes.push({ type: 'para', paragraphs: event.paragraphs, start: event.start, end: event.end });
          break;
        case 'tableStart':
          nodes.push({ type: 'table', table: event.table });
          break;
        case 'error':
          nodes.push({ type: 'error', message: event.message, position: event.position });
          break;
        default:
      }
    },
  });
  feed(parser);
  parser.flush();
  return { nodes, tables: parser.tables };
}
