import {
  TBL, COLS, PAGE, ENDTBL, CORR_WITHDRAW, CELL_SEP, PARA_SEP,
  isDirective, splitPhysicalRow,
} from './format.js';

const encoder = new TextEncoder();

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
  }

  write(chunk) {
    if (!chunk) return;
    let text = chunk;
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
      this._emit({
        type: 'error',
        message: `table ${this.currentTable.id} missing ${ENDTBL}`,
        position: this.byteOffset,
      });
      this.currentTable.end = this.byteOffset;
      this._emit({ type: 'tableEnd', table: this.currentTable, position: this.byteOffset });
      this.currentTable = null;
    }
    this._flushBody();
  }

  _emit(event) {
    this.onEvent(event);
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
        rows: this.sink ? null : [],
        breaks: [],
        corrections: [],
        preamble: [],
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
        this._emit({ type: 'error', message: `${ENDTBL} outside a table`, line, position: start });
        return;
      }
      table.end = start;
      this._emit({ type: 'tableEnd', table, position: start });
      if (this.sink) {
        this.tables.set(table.id, { id: table.id, signed: table.signed, rows: null, corrections: table.corrections, breaks: table.breaks });
      }
      this.currentTable = null;
      this.currentCell = null;
      this.currentRow = null;
      return;
    }

    if (line.startsWith(COLS)) {
      if (!table) {
        this._emit({ type: 'error', message: `${COLS} outside a table`, line, position: start });
        return;
      }
      const count = Number(parseTokens(line).values.n);
      if (!Number.isInteger(count) || count < 1) {
        this._emit({ type: 'error', message: `invalid column count: ${line}`, line, position: start });
        return;
      }
      table.declaredCols = count;
      table.colsDeclaredLate = (table._rowCount || (table.rows ? table.rows.length : 0)) > 0;
      this._emit({ type: 'cols', table, count, position: start });
      return;
    }

    if (line.startsWith(PAGE)) {
      if (!table) {
        this._emit({ type: 'error', message: `${PAGE} outside a table`, line, position: start });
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
        this._emit({ type: 'error', message: `correction for unknown table ${id}`, line, position: start });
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
      this._emit({ type: 'error', message: `unknown directive: ${line}`, line, position: start });
      return;
    }

    if (line.startsWith(CELL_SEP)) {
      if (!table) {
        this._emit({ type: 'error', message: 'physical row outside a table', line, position: start });
        return;
      }
      const parsed = splitPhysicalRow(line);
      const row = {
        index: this.sink ? table._rowCount : table.rows.length,
        tableId: table.id,
        cells: parsed.map((cell) => ({ text: cell.text, kind: cell.kind })),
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
