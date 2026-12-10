import { findMaterials } from './format.js';
import { serializeUnsigned, withdrawnIndices, visibleCols } from './corrections.js';

export class ReferenceWindow {
  constructor(name, { sourceProvider = null } = {}) {
    this.name = name;
    this.sourceProvider = sourceProvider;
    this.tables = new Map();
    this._index = null;
    this.records = [];
  }

  registerTable(table) {
    this.tables.set(table.id, table);
    this._index = null;
  }

  _buildIndex() {
    const index = new Map();
    for (const table of this.tables.values()) {
      for (const row of table.rows) {
        for (const cell of row.cells) {
          for (const material of findMaterials(cell.text)) {
            if (!index.has(material)) index.set(material, []);
            index.get(material).push({ table, row });
          }
        }
      }
    }
    this._index = index;
  }

  has(material) {
    if (!this._index) this._buildIndex();
    return this._index.has(material);
  }

  materials() {
    if (!this._index) this._buildIndex();
    return [...this._index.keys()];
  }

  open(material) {
    if (!this._index) this._buildIndex();
    const hits = this._index.get(material);
    if (!hits) return null;
    const citations = hits.map(({ table, row }) => {
      if (table.signed) {
        const copyText = this.sourceProvider
          ? this.sourceProvider.slice(row.start, row.spanEnd)
          : row.sourceText;
        return {
          signed: true,
          material,
          tableId: table.id,
          rowIndex: row.index,
          copyText,
          origin: { start: row.start, end: row.spanEnd },
        };
      }
      return {
        signed: false,
        material,
        tableId: table.id,
        rowIndex: row.index,
        copyText: serializeUnsigned(table),
        withdrawn: withdrawnIndices(table),
        newColumnBoundaries: visibleCols(table),
      };
    });
    const record = { material, citations, openedAt: this.records.length };
    this.records.push(record);
    return record;
  }
}
