import { PARA_SEP } from './format.js';

export function feedWhole(parser, text) {
  parser.write(text);
  parser.flush();
}

export function feedBytes(parser, text) {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  for (let i = 0; i < bytes.length; i += 1) {
    parser.write(decoder.decode(bytes.subarray(i, i + 1), { stream: true }));
  }
  parser.flush();
}

export function feedBurst(parser, text, rng) {
  const lines = text.split('\n');
  let carry = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = i < lines.length - 1 ? `${lines[i]}\n` : lines[i];
    const cut = 1 + Math.floor(rng() * Math.max(1, line.length));
    const whole = carry + line;
    const at = Math.min(cut, whole.length);
    parser.write(whole.slice(0, at));
    carry = whole.slice(at);
  }
  if (carry) parser.write(carry);
  parser.flush();
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['横梁', '垫片', '支座', '铆钉', '焊缝', '套管', '腹板', '翼缘', '节点', '锚栓'];

function makeCellText(rng, multiline) {
  const lines = [];
  const count = multiline ? 1 + Math.floor(rng() * 3) : 1;
  for (let i = 0; i < count; i += 1) {
    const a = SYLLABLES[Math.floor(rng() * SYLLABLES.length)];
    const b = SYLLABLES[Math.floor(rng() * SYLLABLES.length)];
    lines.push(`${a}-${b}${10 + Math.floor(rng() * 90)}`);
  }
  return lines.join(PARA_SEP);
}

function makeSpec(seed, index) {
  const rng = mulberry32(seed);
  const cols = 2 + (index % 5);
  const rows = 3 + (index % 6);
  const signed = index % 2 === 0;
  const late = index % 3 === 0;
  const withdraw = index % 5 === 2 ? Math.floor(rng() * cols) : null;
  const pageBreakAt = index % 4 === 1 ? 1 + Math.floor(rng() * (rows - 1)) : null;
  const emptySet = new Set();
  const missingSet = new Set();
  const materials = [];
  const specRows = [];

  for (let r = 0; r < rows; r += 1) {
    const rowCells = [];
    const width = late && r === 0 ? Math.max(1, cols - 1 - Math.floor(rng() * 2)) : cols;
    for (let c = 0; c < width; c += 1) {
      const roll = rng();
      if (roll < 0.16) {
        rowCells.push(null);
        emptySet.add(`${r}:${c}`);
      } else if (roll < 0.30 && multilineAllowed(r)) {
        rowCells.push(makeCellText(rng, true));
      } else {
        rowCells.push(makeCellText(rng, false));
      }
    }
    if (r === 0 || rng() < 0.35) {
      const c = Math.floor(rng() * rowCells.length);
      if (rowCells[c] === null) rowCells[c] = `MT-${1000 + index * 10 + r}`;
      else rowCells[c] = `${rowCells[c]} MT-${1000 + index * 10 + r}`;
      materials.push(`MT-${1000 + index * 10 + r}`);
    }
    if (width < cols) for (let c = width; c < cols; c += 1) missingSet.add(`${r}:${c}`);
    specRows.push(rowCells);
  }

  return {
    id: `T${index + 1}`,
    seed,
    cols,
    rows: specRows,
    signed,
    lateCols: late,
    withdrawCol: withdraw,
    pageBreakAt,
    emptySet: [...emptySet],
    missingSet: [...missingSet],
    materials: [...new Set(materials)],
  };
}

function multilineAllowed() {
  return true;
}

export function renderTableSource(spec) {
  const lines = [`@@TBL id=${spec.id}${spec.signed ? ' signed' : ''}`];
  if (!spec.lateCols) lines.push(`@@COLS n=${spec.cols}`);
  spec.rows.forEach((rowCells, r) => {
    lines.push('┃' + rowCells.map((cell) => cell ?? '').join('┃') + '┃');
    if (spec.pageBreakAt !== null && r === spec.pageBreakAt) lines.push('@@PAGE');
  });
  if (spec.lateCols) lines.push(`@@COLS n=${spec.cols}`);
  if (spec.withdrawCol !== null) lines.push(`@@CORR WITHDRAW-COL table=${spec.id} col=${spec.withdrawCol}`);
  lines.push('@@ENDTBL');
  return lines.join('\n');
}

export function generateSuite(count = 40) {
  const sources = [];
  const specs = [];
  for (let i = 0; i < count; i += 1) {
    const spec = makeSpec(1000 + i * 37, i);
    specs.push(spec);
    sources.push(renderTableSource(spec));
  }
  return { specs, text: sources.join('\n') };
}

export function expectedGrid(spec) {
  const withdrawn = spec.withdrawCol === null ? new Set() : new Set([spec.withdrawCol]);
  return spec.rows.map((rowCells, r) => {
    const logical = [];
    for (let c = 0; c < spec.cols; c += 1) {
      if (c >= rowCells.length) {
        logical.push({ status: 'missing', paragraphs: [], originalIndex: c });
      } else if (rowCells[c] === null) {
        logical.push({ status: 'empty', paragraphs: [], originalIndex: c });
      } else {
        logical.push({ status: 'filled', paragraphs: rowCells[c].split(PARA_SEP), originalIndex: c });
      }
    }
    return {
      rowIndex: r,
      cells: logical.filter((entry) => !withdrawn.has(entry.originalIndex)),
    };
  });
}
