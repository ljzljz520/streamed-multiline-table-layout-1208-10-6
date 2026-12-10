import { TableParser } from '../src/parser.js';
import { ReferenceWindow } from '../src/reference.js';
import { effectiveGrid, visibleCols, withdrawnIndices } from '../src/corrections.js';
import { generateSuite, mulberry32 } from '../src/generator.js';
import { findMaterials, MISSING, PARA_SEP } from '../src/format.js';

const els = {
  mode: document.getElementById('mode'),
  speed: document.getElementById('speed'),
  loadDemo: document.getElementById('loadDemo'),
  loadSuite: document.getElementById('loadSuite'),
  start: document.getElementById('start'),
  reset: document.getElementById('reset'),
  stats: document.getElementById('stats'),
  streamView: document.getElementById('streamView'),
  stage: document.getElementById('stage'),
  recordsA: document.getElementById('recordsA'),
  recordsB: document.getElementById('recordsB'),
  toast: document.getElementById('toast'),
};

const DEMO = [
  '附表说明：本稿演示跨页附表，列数声明晚于首行尾到达。',
  '@@TBL id=D1 signed',
  '┃MT-2001 主梁构件┃A 档┃90┃',
  '┃MT-2002 次梁构件┃B 档┃80┃',
  '@@PAGE',
  '┃MT-2003 系杆构件┃C 档┃70┃',
  '@@COLS n=4',
  '┃MT-2004 垫板构件┃D 档┃60┃现场复核一' + PARA_SEP + '现场复核二┃',
  '@@ENDTBL',
  '@@CORR WITHDRAW-COL table=D1 col=2',
  '表外正文：更正已送达，第三列（90/80/70/60）撤回。',
  '@@TBL id=D2',
  '┃MT-2005 未签首格┃将撤回列┃末列保留┃',
  '@@ENDTBL',
  '@@CORR WITHDRAW-COL table=D2 col=1',
].join('\n');

const state = {
  source: '',
  running: false,
  parser: null,
  windows: [
    new ReferenceWindow('甲班', { sourceProvider: { slice: (a, b) => byteSlice(state.source, a, b) } }),
    new ReferenceWindow('乙班'),
  ],
  cardByTable: new Map(),
};

function byteSlice(text, start, end) {
  const enc = new TextEncoder();
  let bytes = 0;
  let s = 0;
  let e = text.length;
  for (let i = 0; i <= text.length; i += 1) {
    if (bytes === start) s = i;
    if (bytes === end) { e = i; break; }
    if (i < text.length) bytes += enc.encode(text[i]).length;
  }
  return text.slice(s, e);
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  setTimeout(() => els.toast.classList.remove('show'), 1600);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function setSource(text) {
  state.source = text;
  resetView();
  els.streamView.textContent = text;
  els.stats.textContent = `稿件 ${text.length} 字符，待排版`;
}

function resetView() {
  state.running = false;
  state.parser = null;
  state.cardByTable.clear();
  state.windows = [
    new ReferenceWindow('甲班', { sourceProvider: { slice: (a, b) => byteSlice(state.source, a, b) } }),
    new ReferenceWindow('乙班'),
  ];
  els.stage.innerHTML = '';
  els.recordsA.innerHTML = '';
  els.recordsB.innerHTML = '';
}

function ensureTableCard(table) {
  let card = state.cardByTable.get(table.id);
  if (card) return card;
  card = document.createElement('div');
  card.className = 'table-card';
  card.innerHTML = `
    <div class="table-head">
      <strong>${table.id}</strong>
      <span class="badge ${table.signed ? 'signed' : 'unsigned'}">${table.signed ? '已签' : '未签'}</span>
      <span class="badge late" hidden>列数迟到</span>
      <span class="badge page" hidden>跨页</span>
      <span class="badge corr" hidden>撤列更正</span>
    </div>
    <table class="grid"><tbody></tbody></table>`;
  els.stage.appendChild(card);
  state.cardByTable.set(table.id, card);
  return card;
}

function renderCell(td, entry) {
  td.className = entry.status === MISSING ? 'missing' : entry.status;
  if (entry.status === MISSING) {
    td.textContent = `缺列#${entry.originalIndex + 1}`;
    td.title = '整列缺失：未提供数据，不会被静默填空';
    return;
  }
  if (entry.status === 'empty') {
    td.textContent = '空单元格';
    td.title = '本身为空，与缺列不同';
    return;
  }
  td.innerHTML = '';
  for (const paragraph of entry.paragraphs) {
    const block = document.createElement('div');
    block.className = 'para-block';
    const materials = findMaterials(paragraph);
    if (materials.length === 0) {
      block.textContent = paragraph;
    } else {
      let rest = paragraph;
      for (const material of materials) {
        const idx = rest.indexOf(material);
        if (idx > 0) block.append(rest.slice(0, idx));
        const link = document.createElement('span');
        link.className = 'material';
        link.textContent = material;
        link.onclick = () => openMaterial(material);
        block.appendChild(link);
        rest = rest.slice(idx + material.length);
      }
      if (rest) block.append(rest);
    }
    td.appendChild(block);
  }
}

function rerenderTable(table) {
  const card = ensureTableCard(table);
  const tbody = card.querySelector('tbody');
  tbody.innerHTML = '';
  const cols = visibleCols(table);
  const head = document.createElement('tr');
  for (const idx of cols) {
    const th = document.createElement('th');
    th.textContent = `列 ${idx + 1}`;
    head.appendChild(th);
  }
  tbody.appendChild(head);

  const breakRows = new Set();
  for (const pos of table.breaks || []) {
    for (const row of table.rows) {
      if (row.start >= pos) {
        breakRows.add(row.index);
        break;
      }
    }
  }
  for (const { row, cells } of effectiveGrid(table)) {
    if (breakRows.has(row.index)) {
      const mark = document.createElement('tr');
      mark.className = 'page-mark';
      const td = document.createElement('td');
      td.colSpan = cols.length;
      td.textContent = '—— 跨页 ——';
      mark.appendChild(td);
      tbody.appendChild(mark);
    }
    const tr = document.createElement('tr');
    tr.dataset.row = row.index;
    for (const entry of cells) {
      const td = document.createElement('td');
      renderCell(td, entry);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }

  card.querySelector('.badge.late').hidden = !table.colsDeclaredLate;
  card.querySelector('.badge.page').hidden = (table.breaks || []).length === 0;
  card.querySelector('.badge.corr').hidden = table.corrections.length === 0;
  if (table.corrections.length) {
    card.querySelector('.badge.corr').textContent = `撤列: ${withdrawnIndices(table).map((i) => i + 1).join(',')}`;
  }
}

function openMaterial(material) {
  const panels = [els.recordsA, els.recordsB];
  state.windows.forEach((win, i) => {
    const record = win.open(material);
    if (!record) return;
    const citation = record.citations[0];
    const box = document.createElement('div');
    box.className = 'record';
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = citation.signed
      ? `${material} · ${citation.tableId} 行${citation.rowIndex + 1} · 已签原件 [${citation.origin.start}..${citation.origin.end})`
      : `${material} · ${citation.tableId} 行${citation.rowIndex + 1} · 未签按新列界 ${citation.newColumnBoundaries.map((c) => c + 1).join('/')}`;
    const pre = document.createElement('pre');
    pre.textContent = citation.copyText;
    const btn = document.createElement('button');
    btn.textContent = '复制引文';
    btn.onclick = async () => {
      await copyText(citation.copyText);
      toast(`已复制 ${material} 的${citation.signed ? '原始引文' : '新列界引文'}`);
    };
    box.append(meta, pre, btn);
    panels[i].prepend(box);
  });
  toast(`材料号 ${material} 已在两个引用窗口打开`);
}

function buildParser() {
  resetView();
  const parser = new TableParser({
    onEvent(event) {
      if (event.type === 'tableStart') {
        ensureTableCard(event.table);
        state.windows.forEach((w) => w.registerTable(event.table));
      } else if (event.type === 'row' || event.type === 'continuation') {
        rerenderTable(event.table);
      } else if (event.type === 'cols' || event.type === 'correction' || event.type === 'pageBreak') {
        rerenderTable(event.table);
      } else if (event.type === 'tableEnd') {
        rerenderTable(event.table);
      } else if (event.type === 'para') {
        const div = document.createElement('div');
        div.className = 'body-para';
        div.textContent = event.paragraphs.join('\n');
        els.stage.appendChild(div);
      } else if (event.type === 'error') {
        const div = document.createElement('div');
        div.className = 'body-para';
        div.style.borderLeftColor = '#f08080';
        div.textContent = `解析错误：${event.message}`;
        els.stage.appendChild(div);
      }
    },
  });
  state.parser = parser;
  return parser;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  if (state.running || !state.source) return;
  state.running = true;
  els.start.disabled = true;
  const parser = buildParser();
  const mode = els.mode.value;
  const speed = Number(els.speed.value);
  const delay = Math.max(0, 110 - speed);
  const t0 = performance.now();

  if (mode === 'whole') {
    parser.write(state.source);
    parser.flush();
  } else if (mode === 'bytes') {
    const bytes = new TextEncoder().encode(state.source);
    const decoder = new TextDecoder();
    const step = Math.max(1, Math.floor(bytes.length / 400));
    for (let i = 0; i < bytes.length; i += step) {
      parser.write(decoder.decode(bytes.subarray(i, i + step), { stream: true }));
      if (delay) await sleep(delay);
    }
    parser.flush();
  } else {
    const lines = state.source.split('\n');
    const rng = mulberry32(2026);
    let carry = '';
    for (let i = 0; i < lines.length; i += 1) {
      const line = i < lines.length - 1 ? `${lines[i]}\n` : lines[i];
      const cut = 1 + Math.floor(rng() * Math.max(1, line.length));
      const whole = carry + line;
      parser.write(whole.slice(0, Math.min(cut, whole.length)));
      carry = whole.slice(Math.min(cut, whole.length));
      if (delay) await sleep(delay);
    }
    if (carry) parser.write(carry);
    parser.flush();
  }

  const elapsed = performance.now() - t0;
  els.stats.textContent = `排版完成 · ${parser.tables.size} 张表 · ${elapsed.toFixed(0)} ms · 模式：${els.mode.options[els.mode.selectedIndex].text}`;
  state.running = false;
  els.start.disabled = false;
}

els.loadDemo.onclick = () => setSource(DEMO);
els.loadSuite.onclick = () => {
  const suite = generateSuite(40);
  setSource(suite.text);
};
els.start.onclick = run;
els.reset.onclick = () => setSource(state.source || '');

setSource(DEMO);
