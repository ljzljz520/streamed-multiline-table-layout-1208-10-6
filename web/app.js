import { TableParser } from '../src/parser.js';
import { ReferenceWindow } from '../src/reference.js';
import { effectiveGrid, visibleCols, withdrawnIndices } from '../src/corrections.js';
import { generateSuite, mulberry32 } from '../src/generator.js';
import { findMaterials, MISSING, PARA_SEP } from '../src/format.js';
import { extractLines, buildQuotation, tableClosed, formatAmount } from '../src/quotation.js';

const els = {
  mode: document.getElementById('mode'),
  speed: document.getElementById('speed'),
  loadDemo: document.getElementById('loadDemo'),
  loadSuite: document.getElementById('loadSuite'),
  loadQuote: document.getElementById('loadQuote'),
  start: document.getElementById('start'),
  reset: document.getElementById('reset'),
  stats: document.getElementById('stats'),
  streamView: document.getElementById('streamView'),
  stage: document.getElementById('stage'),
  recordsA: document.getElementById('recordsA'),
  recordsB: document.getElementById('recordsB'),
  buildQuote: document.getElementById('buildQuote'),
  issueQuote: document.getElementById('issueQuote'),
  exportQuote: document.getElementById('exportQuote'),
  quoteStats: document.getElementById('quoteStats'),
  quoteTables: document.getElementById('quoteTables'),
  quoteDraft: document.getElementById('quoteDraft'),
  quoteDraftBody: document.getElementById('quoteDraftBody'),
  disputeBox: document.getElementById('disputeBox'),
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

const QUOTE_DEMO = [
  '采购附表说明：本稿含跨页、引号伪分隔符与“另加12”备注，演示报价签发全流程。',
  '@@TBL id=Q1 signed',
  '@@COLS n=8',
  '┃品号┃品名┃规格┃单位┃数量┃单价┃金额┃备注┃',
  '┃MT-1001┃主梁构件┃规格A┃套┃3┃100.00┃300.00┃按期交货┃',
  '┃MT-1002┃锚栓套件┃规格B┃件┃5┃20.00┃100.00┃另加12┃',
  '┃MT-1003┃稀有材料┃"规格带┃伪分隔"┃千克┃2┃500.00┃1000.00┃┃',
  '@@PAGE',
  '┃MT-1004┃续页材料┃规格C┃┃4┃250.00┃1000.00┃沿用前页单位待补┃',
  '@@UNIT table=Q1 col=3 unit=千克 carry',
  '┃MT-1005┃换单位材料┃规格D┃┃1┃800.00┃800.00┃真正换单位，待核┃',
  '@@ENDTBL',
  '@@TBL id=Q2',
  '@@ROLES c0=品号 c1=金额 c2=备注',
  '┃MT-2001┃99.99┃面议另议┃',
  '@@ENDTBL',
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
  quotation: null,
  picks: new Map(),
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
  state.quotation = null;
  state.picks = new Map();
  state.windows = [
    new ReferenceWindow('甲班', { sourceProvider: { slice: (a, b) => byteSlice(state.source, a, b) } }),
    new ReferenceWindow('乙班'),
  ];
  els.stage.innerHTML = '';
  els.recordsA.innerHTML = '';
  els.recordsB.innerHTML = '';
  els.quoteTables.innerHTML = '';
  els.quoteDraft.hidden = true;
  els.quoteDraftBody.innerHTML = '';
  els.disputeBox.hidden = true;
  els.quoteStats.textContent = '尚未生成草稿';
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
  renderQuoteBench();
}

els.loadDemo.onclick = () => setSource(DEMO);
els.loadSuite.onclick = () => {
  const suite = generateSuite(40);
  setSource(suite.text);
};
els.loadQuote.onclick = () => setSource(QUOTE_DEMO);
els.start.onclick = run;
els.reset.onclick = () => setSource(state.source || '');

function renderQuoteBench() {
  els.quoteTables.innerHTML = '';
  if (!state.parser) return;
  for (const table of state.parser.tables.values()) {
    const lines = extractLines(table);
    if (lines.length === 0) continue;
    const closed = tableClosed(table);
    const card = document.createElement('div');
    card.className = `quote-card${closed ? '' : ' blocked-table'}`;
    const head = document.createElement('div');
    head.className = 'table-head';
    head.innerHTML = `<strong>${table.id}</strong>
      <span class="badge ${closed ? 'signed' : 'corr'}">${closed ? '已闭合' : '未闭合·禁签'}</span>
      <span class="badge unsigned">可报价行 ${lines.length}</span>`;
    card.appendChild(head);

    const grid = document.createElement('table');
    grid.className = 'grid';
    const thead = document.createElement('tr');
    ['勾选', '源行', '品号', '单位', '数量', '单价', '金额', '备注', '状态'].forEach((h) => {
      const th = document.createElement('th');
      th.textContent = h;
      thead.appendChild(th);
    });
    grid.appendChild(thead);

    for (const line of lines) {
      const tr = document.createElement('tr');
      tr.className = line.status === 'ready' ? 'row-ready' : 'row-blocked';
      const pickTd = document.createElement('td');
      pickTd.className = 'pick-cell';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = line.status !== 'ready' || !closed;
      cb.checked = state.picks.get(line.id) === true;
      cb.onchange = () => {
        if (cb.checked) state.picks.set(line.id, line);
        else state.picks.delete(line.id);
        updateQuoteStats();
      };
      pickTd.appendChild(cb);
      const cells = [
        String(line.sourceRow + 1),
        line.code,
        line.unit ? line.unit : '（待核）',
        String(line.qty ?? ''),
        line.unitPrice == null ? '' : formatAmount(line.unitPrice),
        formatAmount(line.amount || 0),
        line.remark || '',
        line.status === 'ready' ? '可签' : line.problems.join('、'),
      ];
      tr.appendChild(pickTd);
      cells.forEach((text, idx) => {
        const td = document.createElement('td');
        td.textContent = text;
        if (idx === 6) td.className = 'remark-cell';
        if (idx === 1 && !line.unit) td.classList.add('unit-pending');
        tr.appendChild(td);
      });
      grid.appendChild(tr);
    }
    card.appendChild(grid);
    els.quoteTables.appendChild(card);
  }
  updateQuoteStats();
}

function updateQuoteStats() {
  if (!state.quotation) {
    els.quoteStats.textContent = `已勾选 ${state.picks.size} 行（待核与未闭合行不可勾）`;
  }
}

function selectedLines() {
  return [...state.picks.values()];
}

els.buildQuote.onclick = () => {
  const picked = selectedLines();
  if (picked.length === 0) {
    toast('请先勾选至少一条可签材料行');
    return;
  }
  const ids = new Set(picked.map((l) => l.id));
  const tables = [...state.parser.tables.values()];
  const quotation = buildQuotation(`QT-${Date.now()}`, tables, (line) => ids.has(line.id));
  state.quotation = quotation;
  renderDraft();
  toast(`已生成草稿，含 ${quotation.lines.length} 行`);
};

function renderDraft() {
  const q = state.quotation;
  if (!q) return;
  els.quoteDraft.hidden = false;
  els.quoteDraftBody.innerHTML = '';
  const head = document.createElement('tr');
  ['源表', '源行', '品号', '单位', '数量', '金额', '备注', '状态', '回溯'].forEach((h) => {
    const th = document.createElement('th');
    th.textContent = h;
    head.appendChild(th);
  });
  els.quoteDraftBody.appendChild(head);

  for (const line of q.lines) {
    const tr = document.createElement('tr');
    if (line.isDifference) tr.classList.add('delta');
    const vals = [
      line.tableId,
      line.sourceRow + 1,
      line.code,
      line.unit ?? '（待核）',
      line.qty ?? '',
      formatAmount(line.amount || 0),
      line.remark || '',
      line.signState === 'signed' ? '已签' : line.status,
    ];
    vals.forEach((v) => {
      const td = document.createElement('td');
      td.textContent = String(v);
      tr.appendChild(td);
    });
    const traceTd = document.createElement('td');
    const btn = document.createElement('button');
    btn.textContent = '查原始单元格';
    btn.onclick = () => showDispute(line);
    traceTd.appendChild(btn);
    tr.appendChild(traceTd);
    els.quoteDraftBody.appendChild(tr);
  }
  const totals = q.totals();
  els.quoteStats.textContent = `${q.issued ? '已签发' : '草稿'} · ${totals.count} 行 · 合计 ${formatAmount(totals.amountCents)}`;
}

function showDispute(line) {
  const table = state.parser.tables.get(line.tableId);
  const row = table.rows[line.sourceRow];
  const slice = byteSlice(state.source, line.origin.start, line.origin.end);
  els.disputeBox.hidden = false;
  els.disputeBox.innerHTML = '';
  const title = document.createElement('div');
  title.innerHTML = `<strong>争议回溯 · ${line.code}</strong>（${line.tableId} 源行 ${line.sourceRow + 1}，字节区间 [${line.origin.start}..${line.origin.end})）`;
  const pre = document.createElement('pre');
  pre.textContent = slice;
  const meta = document.createElement('div');
  meta.className = 'hint';
  meta.textContent = `金额列实值 ${formatAmount(line.amount || 0)}；备注列原文“${line.remark || '（空）'}”，两栏不串列。物理格数 ${row.cells.length}`;
  els.disputeBox.append(title, pre, meta);
}

els.issueQuote.onclick = () => {
  const q = state.quotation;
  if (!q) {
    toast('请先生成报价草稿');
    return;
  }
  try {
    q.issue({ tableOf: (id) => state.parser.tables.get(id) });
    renderDraft();
    toast('正式报价已签发，行项已冻结并留存快照');
  } catch (err) {
    toast(err.message.split('\n')[0]);
  }
};

els.exportQuote.onclick = () => {
  const q = state.quotation;
  if (!q) {
    toast('请先生成报价草稿');
    return;
  }
  const text = q.exportText();
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${q.id}.txt`;
  a.click();
  URL.revokeObjectURL(url);
  toast('报价文本已导出');
};

setSource(DEMO);
