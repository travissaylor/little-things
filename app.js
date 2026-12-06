import { getAll, write } from './db.js';
import { checkRepo, pull, push, SYNC_FILE } from './sync.js';

// ---------- dates (all local, ISO yyyy-mm-dd strings; weeks start Monday) ----------
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const mondayOf = (s) => { const d = parse(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const today = () => iso(new Date());
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (s, withYear = false) => {
  const d = parse(s);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${withYear ? `, ${d.getFullYear()}` : ''}`;
};
function weekTitle(w) {
  const a = parse(w), b = parse(addDays(w, 6));
  return a.getMonth() === b.getMonth()
    ? `${MONTHS[a.getMonth()]} ${a.getDate()} – ${b.getDate()}`
    : `${MONTHS[a.getMonth()]} ${a.getDate()} – ${MONTHS[b.getMonth()]} ${b.getDate()}`;
}
const weeksBetween = (a, b) => Math.round((parse(b) - parse(a)) / (7 * 864e5));

const now = () => new Date().toISOString();
const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- state ----------
const S = {
  items: new Map(), // id -> item
  marks: new Map(), // key -> mark
  notes: new Map(), // date -> note
  meta: {},
  view: 'week',
  week: mondayOf(today()),
  shownToday: today(),
  statsAll: false,
};

// Starting items and the weeks they started in the paper notebook (Laundry and Mow were added the 2nd week).
const DEFAULT_ITEMS = [
  ['daily', 'M', 'Movement', '2026-08-03'], ['daily', 'S', 'Supplements', '2026-08-03'],
  ['daily', 'C', 'Calendar', '2026-08-03'], ['daily', 'P', 'Plants', '2026-08-03'],
  ['weekly', 'E', 'Exercise', '2026-08-03'], ['weekly', 'G', 'Groceries', '2026-08-03'],
  ['weekly', 'L', 'Laundry', '2026-08-10'], ['weekly', 'M', 'Mow lawn', '2026-08-10'],
];

const markKey = (kind, period, itemId) => `${kind === 'daily' ? 'd' : 'w'}:${period}:${itemId}`;
const isDone = (kind, period, itemId) => !!S.marks.get(markKey(kind, period, itemId))?.done;
const byOrder = (a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt);
const liveItems = (kind) => [...S.items.values()].filter((i) => !i.deleted && i.kind === kind).sort(byOrder);
const activeIn = (item, week) => item.firstWeek <= week && (!item.lastWeek || week <= item.lastWeek);
const isRetired = (item) => !!item.lastWeek && item.lastWeek < mondayOf(today());

function doneInWeek(item, week) {
  if (item.kind === 'weekly') return isDone('weekly', week, item.id);
  for (let i = 0; i < 7; i++) if (isDone('daily', addDays(week, i), item.id)) return true;
  return false;
}
// Items shown for a week: those active that week, plus any with data that week (history is never hidden).
const itemsForWeek = (kind, week) => liveItems(kind).filter((i) => activeIn(i, week) || doneInWeek(i, week));
const hasData = (item) => [...S.marks.values()].some((m) => m.itemId === item.id && m.done);

async function setMeta(key, value) {
  S.meta[key] = value;
  await write({ meta: [{ key, value }] });
}

// ---------- load / seed ----------
async function load() {
  const [items, marks, notes, meta] = await Promise.all(['items', 'marks', 'notes', 'meta'].map(getAll));
  items.forEach((i) => S.items.set(i.id, i));
  marks.forEach((m) => S.marks.set(m.key, m));
  notes.forEach((n) => S.notes.set(n.date, n));
  meta.forEach((m) => (S.meta[m.key] = m.value));
  if (!S.meta.seeded && S.items.size === 0) {
    const ts = now(), week = mondayOf(today());
    // Fixed ids and an epoch updatedAt: if storage is ever wiped and the app re-seeds, restoring a backup
    // matches these ids and any real edit in the backup wins, so nothing is duplicated.
    const seeded = DEFAULT_ITEMS.map(([kind, label, name, first], i) => ({
      id: `seed-${kind}-${label}`, kind, label, name, order: i * 10, firstWeek: first < week ? first : week, lastWeek: null,
      deleted: false, createdAt: ts, updatedAt: new Date(0).toISOString(),
    }));
    seeded.forEach((i) => S.items.set(i.id, i));
    await write({ items: seeded, events: seeded.map((i) => ({ id: uid(), ts, type: 'item', item: i })) });
    await setMeta('seeded', true);
  }
}

// ---------- mutations ----------
async function toggle(kind, period, itemId) {
  const key = markKey(kind, period, itemId);
  const prev = S.marks.get(key);
  const done = !prev?.done;
  const ts = now();
  const mark = { key, kind, period, itemId, done, checkedAt: done ? ts : null, updatedAt: ts };
  S.marks.set(key, mark);
  await write({ marks: [mark], events: [{ id: uid(), ts, type: 'mark', kind, period, itemId, done }] });
  scheduleSync();
  return done;
}

async function saveNote(date, text) {
  text = text.trim();
  const prev = S.notes.get(date);
  if ((prev?.text || '') === text) return;
  const ts = now();
  const note = { date, text, updatedAt: ts };
  S.notes.set(date, note);
  await write({ notes: [note], events: [{ id: uid(), ts, type: 'note', date, text }] });
  scheduleSync();
}

async function saveItems(items) {
  const ts = now();
  items.forEach((i) => { i.updatedAt = ts; S.items.set(i.id, i); });
  await write({ items, events: items.map((i) => ({ id: uid(), ts, type: 'item', item: { ...i } })) });
  scheduleSync();
}

async function move(id, dir) {
  const item = S.items.get(id);
  const list = liveItems(item.kind);
  const visible = list.filter((i) => isRetired(i) === isRetired(item));
  const j = visible.indexOf(item) + dir;
  if (j < 0 || j >= visible.length) return;
  const other = visible[j];
  const a = list.indexOf(item), b = list.indexOf(other);
  [list[a], list[b]] = [list[b], list[a]];
  const changed = list.filter((it, idx) => it.order !== idx * 10).map((it) => ({ ...it, order: list.indexOf(it) * 10 }));
  await saveItems(changed);
}

// ---------- rendering ----------
const $ = (sel) => document.querySelector(sel);
const view = $('#view');
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';

function render() {
  S.shownToday = today();
  document.querySelectorAll('.tabbar button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === S.view ? 'page' : 'false'));
  if (S.view === 'week') renderWeek();
  else if (S.view === 'stats') renderStats();
  else renderSettings();
}

function relWeek(w, cur) {
  const n = weeksBetween(w, cur);
  if (n === 0) return 'This week';
  if (n === 1) return 'Last week';
  if (n === -1) return 'Next week';
  return n > 0 ? `${n} weeks ago` : `In ${-n} weeks`;
}

function backupNag() {
  const last = S.meta.lastBackupAt;
  const anyData = [...S.marks.values()].some((m) => m.done) || S.notes.size;
  if (S.meta.sync?.enabled) {
    return S.meta.sync.lastError ? `<button class="nag" data-view="settings">Sync problem: ${esc(S.meta.sync.lastError)} · <u>Settings</u></button>` : '';
  }
  if (!anyData) return '';
  const days = last ? Math.floor((Date.now() - new Date(last)) / 864e5) : null;
  if (days !== null && days < 14) return '';
  // No backup yet: give it a week of use before nagging.
  const firstUse = Math.min(...[...S.items.values()].map((i) => new Date(i.createdAt)));
  if (days === null && Date.now() - firstUse < 7 * 864e5) return '';
  return `<button class="nag" data-act="backup">${days === null ? 'No backup yet' : `Last backup ${days} days ago`} · <u>Back up now</u></button>`;
}

function renderWeek() {
  const w = S.week, t = today(), cur = mondayOf(t);
  const daily = itemsForWeek('daily', w), weekly = itemsForWeek('weekly', w);
  const head = daily.map((i) => `<div class="colhead" title="${esc(i.name)}">${esc(i.label)}</div>`).join('');
  let rows = '';
  for (let d = 0; d < 7; d++) {
    const date = addDays(w, d), note = S.notes.get(date)?.text;
    const isToday = date === t;
    rows += `<div class="dayrow${isToday ? ' today' : ''}${date > t ? ' future' : ''}"${isToday ? ' aria-current="date"' : ''}>
      <div class="dayname"><b>${DAYS[d]}</b><span>${parse(date).getDate()}</span></div>
      ${daily.map((i) => `<button class="cell" data-act="toggle" data-kind="daily" data-period="${date}" data-item="${i.id}" aria-pressed="${isDone('daily', date, i.id)}" aria-label="${esc(i.name)}, ${DAYS[d]}">${CHECK}</button>`).join('')}
      <button class="notebtn${note ? ' has' : ''}" data-act="note" data-date="${date}" aria-label="Note for ${DAYS[d]}">${PENCIL}</button>
      ${note ? `<button class="notetext" data-act="note" data-date="${date}">${esc(note)}</button>` : ''}
    </div>`;
  }
  const legend = (items) => items.map((i) => `<span><b>${esc(i.label)}</b> ${esc(i.name)}</span>`).join('');
  view.innerHTML = `
    <header class="weekbar">
      <button class="nav" data-act="prev" aria-label="Previous week">‹</button>
      <div class="wt">
        <h1>${weekTitle(w)}</h1>
        <p>${parse(w).getFullYear()} · ${relWeek(w, cur)}</p>
      </div>
      <button class="nav" data-act="next" aria-label="Next week">›</button>
    </header>
    ${w !== cur ? '<button class="todaybtn" data-act="today">Go to this week</button>' : ''}
    ${backupNag()}
    <section class="card">
      <h2>Daily</h2>
      ${daily.length ? `<div class="grid" style="--cols:${daily.length}">
        <div class="dayrow head"><div></div>${head}<div></div></div>
        ${rows}
      </div>
      <p class="legend">${legend(daily)}</p>` : '<p class="empty">No daily items this week. Add some in Settings.</p>'}
    </section>
    <section class="card">
      <h2>Weekly</h2>
      ${weekly.length ? `<div class="weekly">${weekly.map((i) => `
        <button class="wk" data-act="toggle" data-kind="weekly" data-period="${w}" data-item="${i.id}" aria-pressed="${isDone('weekly', w, i.id)}">
          <span class="box">${CHECK}</span><span class="lbl">${esc(i.label)}</span><span class="nm">${esc(i.name)}</span>
        </button>`).join('')}</div>` : '<p class="empty">No weekly items this week.</p>'}
    </section>`;
  if (!daily.length) {
    // Only shown when the grid is empty: dayless notes would otherwise be unreachable.
    const notes = [...Array(7)].map((_, d) => addDays(w, d)).filter((date) => S.notes.get(date)?.text);
    if (notes.length) view.querySelector('.card').insertAdjacentHTML('beforeend', notes.map((date) => `<p class="legend"><b>${DAYS[(parse(date).getDay() + 6) % 7]}</b> ${esc(S.notes.get(date).text)}</p>`).join(''));
  }
}

// ---------- stats ----------
function firstTrackedWeek() {
  let first = mondayOf(today());
  for (const i of S.items.values()) if (!i.deleted && i.firstWeek < first) first = i.firstWeek;
  for (const m of S.marks.values()) if (m.done) { const w = mondayOf(m.period); if (w < first) first = w; }
  return first;
}
function trackedWeeks() {
  const out = [], cur = mondayOf(today());
  for (let w = firstTrackedWeek(); w <= cur; w = addDays(w, 7)) out.push(w);
  return out;
}
// Days of week w that have happened (so the current week isn't penalised for the future).
const elapsedDays = (w) => { const t = today(); let n = 0; for (let d = 0; d < 7; d++) if (addDays(w, d) <= t) n++; return n; };

function renderStats() {
  const all = trackedWeeks().reverse();
  const weeks = S.statsAll ? all : all.slice(0, 12);
  const cols = ['daily', 'weekly'].flatMap((kind) => liveItems(kind).filter((i) => weeks.some((w) => itemsForWeek(kind, w).includes(i))));
  const tot = new Map(cols.map((i) => [i.id, { done: 0, possible: 0 }]));
  const body = weeks.map((w) => {
    const shown = new Set([...itemsForWeek('daily', w), ...itemsForWeek('weekly', w)]);
    const n = elapsedDays(w);
    return `<tr><th scope="row">${fmtDay(w, parse(w).getFullYear() !== new Date().getFullYear())}</th>${cols.map((i) => {
      if (!shown.has(i)) return '<td class="na">·</td>';
      const t = tot.get(i.id);
      if (i.kind === 'weekly') {
        const d = isDone('weekly', w, i.id);
        t.possible++; t.done += d;
        return `<td style="--p:${d ? 1 : 0}"${d ? ' class="hi"' : ''}>${d ? '✓' : ''}</td>`;
      }
      let c = 0;
      for (let d = 0; d < n; d++) c += isDone('daily', addDays(w, d), i.id);
      t.possible += n; t.done += c;
      return `<td style="--p:${n ? c / n : 0}"${n && c / n > 0.5 ? ' class="hi"' : ''} title="${c} of ${n} days">${c}</td>`;
    }).join('')}</tr>`;
  }).join('');
  const nd = cols.filter((i) => i.kind === 'daily').length, nw = cols.length - nd;
  const pct = (t) => (t.possible ? Math.round((100 * t.done) / t.possible) + '%' : '–');
  view.innerHTML = `
    <header class="pagehead"><h1>History</h1><p>${weeks.length} of ${all.length} week${all.length === 1 ? '' : 's'} · daily cells count the days done</p></header>
    <section class="card scroll">
      ${cols.length ? `<table class="stats">
        <thead>
          <tr><th></th>${nd ? `<th colspan="${nd}" class="grp">Daily</th>` : ''}${nw ? `<th colspan="${nw}" class="grp">Weekly</th>` : ''}</tr>
          <tr><th scope="col">Week</th>${cols.map((i) => `<th scope="col" title="${esc(i.name)}">${esc(i.label)}</th>`).join('')}</tr>
        </thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th scope="row">Rate</th>${cols.map((i) => `<td>${pct(tot.get(i.id))}</td>`).join('')}</tr></tfoot>
      </table>
      <p class="legend">${cols.map((i) => `<span><b>${esc(i.label)}</b> ${esc(i.name)}</span>`).join('')}</p>` : '<p class="empty">Nothing tracked yet.</p>'}
      ${all.length > 12 ? `<button class="btn" data-act="stats-all">${S.statsAll ? 'Show last 12 weeks' : 'Show all weeks'}</button>` : ''}
    </section>`;
}

// ---------- settings ----------
const ARROW = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d === 'up' ? 'M12 19V5M6 11l6-6 6 6' : 'M12 5v14M6 13l6 6 6-6'}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
function itemRow(i, idx, list) {
  const since = i.lastWeek ? `${fmtDay(i.firstWeek)} – ${fmtDay(addDays(i.lastWeek, 6), true)}` : `since ${fmtDay(i.firstWeek, true)}`;
  return `<li>
    <span class="badge">${esc(i.label)}</span>
    <span class="nm">${esc(i.name)}<small>${since}</small></span>
    <button class="icon" data-act="up" data-item="${i.id}" aria-label="Move ${esc(i.name)} up"${idx === 0 ? ' disabled' : ''}>${ARROW('up')}</button>
    <button class="icon" data-act="down" data-item="${i.id}" aria-label="Move ${esc(i.name)} down"${idx === list.length - 1 ? ' disabled' : ''}>${ARROW('down')}</button>
    <button class="icon" data-act="edit-item" data-item="${i.id}" aria-label="Edit ${esc(i.name)}">${PENCIL}</button>
  </li>`;
}

function itemSection(kind, title) {
  const list = liveItems(kind);
  const active = list.filter((i) => !isRetired(i)), retired = list.filter(isRetired);
  return `<section class="card">
    <h2>${title}</h2>
    <ul class="items">${active.map(itemRow).join('') || '<li class="empty">None</li>'}</ul>
    ${retired.length ? `<details><summary>Retired (${retired.length})</summary><ul class="items">${retired.map(itemRow).join('')}</ul></details>` : ''}
    <button class="btn" data-act="add-item" data-kind="${kind}">+ Add ${kind} item</button>
  </section>`;
}

function renderSettings() {
  const last = S.meta.lastBackupAt;
  view.innerHTML = `
    <header class="pagehead"><h1>Settings</h1></header>
    ${itemSection('daily', 'Daily items')}
    ${itemSection('weekly', 'Weekly items')}
    ${syncCard()}
    <section class="card">
      <h2>Backup &amp; export</h2>
      <p class="hint">${S.meta.sync?.enabled ? 'Sync keeps a copy on GitHub; a file backup is an extra copy.' : 'Data lives only on this device. Save a backup to Files / iCloud Drive now and then.'}
        ${last ? `Last file backup: ${new Date(last).toLocaleString()}.` : ''}</p>
      <div class="btns">
        <button class="btn primary" data-act="backup">Back up (JSON)</button>
        <button class="btn" data-act="csv-checks">Checks CSV</button>
        <button class="btn" data-act="csv-notes">Notes CSV</button>
        <label class="btn">Restore from JSON…<input type="file" accept=".json,application/json" data-act="restore" hidden></label>
      </div>
      <p class="hint" id="storage-status"></p>
    </section>
    <p class="foot">Little Things · Enjoy the little things :)</p>`;
  storageStatus();
}

async function storageStatus() {
  const el = $('#storage-status');
  if (!el || !navigator.storage?.persisted) return;
  const p = await navigator.storage.persisted();
  el.textContent = p ? 'Storage is marked persistent.' : 'Storage is not marked persistent; the browser may clear it if space runs low.';
}

// ---------- item dialog ----------
const itemDlg = $('#item-dlg');
function openItemDialog(id, kind) {
  const item = id ? S.items.get(id) : null;
  const f = itemDlg.querySelector('form');
  f.reset();
  f.dataset.id = id || '';
  f.dataset.kind = item?.kind || kind;
  itemDlg.querySelector('h2').textContent = item ? `Edit ${item.kind} item` : `New ${kind} item`;
  f.elements.label.value = item?.label || '';
  f.elements.fullname.value = item?.name || '';
  f.firstWeek.value = item?.firstWeek || mondayOf(today());
  f.lastWeek.value = item?.lastWeek || '';
  const used = item && hasData(item);
  f.querySelector('[value=delete]').hidden = !item || used;
  f.querySelector('[value=retire]').hidden = !item || !!item.lastWeek;
  f.querySelector('[value=restore]').hidden = !item || !item.lastWeek;
  itemDlg.returnValue = '';
  itemDlg.showModal();
}

itemDlg.addEventListener('close', async () => {
  const f = itemDlg.querySelector('form');
  const action = itemDlg.returnValue;
  if (!['save', 'retire', 'restore', 'delete'].includes(action)) return;
  const id = f.dataset.id, cur = mondayOf(today());
  const base = id ? { ...S.items.get(id) } : {
    id: uid(), kind: f.dataset.kind, order: (Math.max(-10, ...liveItems(f.dataset.kind).map((i) => i.order)) + 10),
    deleted: false, createdAt: now(),
  };
  const label = f.elements.label.value.trim(), name = f.elements.fullname.value.trim();
  if (action === 'save' && (!label || !name)) return;
  Object.assign(base, {
    label: label || base.label, name: name || base.name,
    firstWeek: f.firstWeek.value ? mondayOf(f.firstWeek.value) : base.firstWeek || cur,
    lastWeek: f.lastWeek.value ? mondayOf(f.lastWeek.value) : null,
  });
  if (action === 'retire') {
    // Hide from this week on, unless something was already checked this week.
    base.lastWeek = doneInWeek(base, cur) ? cur : addDays(cur, -7);
  }
  if (action === 'restore') base.lastWeek = null;
  if (action === 'delete') base.deleted = true;
  await saveItems([base]);
  render();
});

// ---------- note dialog ----------
const noteDlg = $('#note-dlg');
function openNoteDialog(date) {
  const f = noteDlg.querySelector('form');
  f.dataset.date = date;
  noteDlg.querySelector('h2').textContent = `${DAYS[(parse(date).getDay() + 6) % 7]}, ${fmtDay(date, true)}`;
  f.text.value = S.notes.get(date)?.text || '';
  noteDlg.returnValue = '';
  noteDlg.showModal();
  f.text.focus();
}
noteDlg.addEventListener('close', async () => {
  const f = noteDlg.querySelector('form');
  if (noteDlg.returnValue === 'save') await saveNote(f.dataset.date, f.text.value);
  else if (noteDlg.returnValue === 'clear') await saveNote(f.dataset.date, '');
  else return;
  render();
});

// ---------- export / import ----------
function tidyRows() {
  const t = today(), daily = [], weekly = [];
  const info = (i) => ({ item_id: i.id, item_label: i.label, item_name: i.name });
  for (const w of trackedWeeks()) {
    for (const i of itemsForWeek('daily', w)) {
      for (let d = 0; d < 7; d++) {
        const date = addDays(w, d);
        if (date > t) break;
        const m = S.marks.get(markKey('daily', date, i.id));
        daily.push({ kind: 'daily', week_start: w, date, weekday: DAYS[d], ...info(i), done: m?.done ? 1 : 0, checked_at: m?.done ? m.checkedAt : '' });
      }
    }
    for (const i of itemsForWeek('weekly', w)) {
      const m = S.marks.get(markKey('weekly', w, i.id));
      weekly.push({ kind: 'weekly', week_start: w, date: '', weekday: '', ...info(i), done: m?.done ? 1 : 0, checked_at: m?.done ? m.checkedAt : '' });
    }
  }
  daily.sort((a, b) => a.date.localeCompare(b.date) || 0);
  return { daily, weekly };
}

function noteRows() {
  return [...S.notes.values()].filter((n) => n.text).sort((a, b) => a.date.localeCompare(b.date)).map((n) => ({
    date: n.date, week_start: mondayOf(n.date), weekday: DAYS[(parse(n.date).getDay() + 6) % 7], note: n.text, updated_at: n.updatedAt,
  }));
}

function toCSV(rows, cols) {
  const cell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

async function buildBackup() {
  const { daily, weekly } = tidyRows();
  return {
    app: 'little-things',
    schema: 1,
    exported_at: now(),
    daily, weekly, notes: noteRows(),
    raw: await rawSnapshot(),
  };
}

async function rawSnapshot() {
  return {
    items: [...S.items.values()],
    marks: [...S.marks.values()],
    notes: [...S.notes.values()],
    events: (await getAll('events')).sort((a, b) => a.ts.localeCompare(b.ts)),
  };
}

async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}

const stamp = () => today();
async function doBackup() {
  const data = await buildBackup();
  if (await saveFile(`little-things-${stamp()}.json`, JSON.stringify(data, null, 1), 'application/json')) {
    await setMeta('lastBackupAt', now());
    toast('Backup saved');
    render();
  }
}

const CHECK_COLS = ['kind', 'week_start', 'date', 'weekday', 'item_id', 'item_label', 'item_name', 'done', 'checked_at'];
async function exportChecks() {
  const { daily, weekly } = tidyRows();
  await saveFile(`little-things-checks-${stamp()}.csv`, toCSV([...daily, ...weekly], CHECK_COLS), 'text/csv');
}
async function exportNotes() {
  await saveFile(`little-things-notes-${stamp()}.csv`, toCSV(noteRows(), ['date', 'week_start', 'weekday', 'note', 'updated_at']), 'text/csv');
}

const newer = (a, b) => !b || (a.updatedAt || '') > (b.updatedAt || '');
// Merge a backup into local data. Records are matched by id/key; the newer updatedAt wins. Safe to repeat.
async function mergeBackup(data) {
  const raw = data?.raw;
  if (data?.app !== 'little-things' || !raw) throw new Error('Not a Little Things backup file.');
  const ch = { items: [], marks: [], notes: [], events: [] };
  for (const i of raw.items || []) if (i?.id && i.kind && newer(i, S.items.get(i.id))) { S.items.set(i.id, i); ch.items.push(i); }
  for (const m of raw.marks || []) if (m?.key && newer(m, S.marks.get(m.key))) { S.marks.set(m.key, m); ch.marks.push(m); }
  for (const n of raw.notes || []) if (n?.date && newer(n, S.notes.get(n.date))) { S.notes.set(n.date, n); ch.notes.push(n); }
  const known = new Set((await getAll('events')).map((e) => e.id));
  ch.events = (raw.events || []).filter((e) => e?.id && !known.has(e.id));
  await write(ch);
  return ch.items.length + ch.marks.length + ch.notes.length;
}

// True when local data has anything the remote copy lacks (so it needs a push).
function localAhead(local, remote) {
  for (const [store, k] of [['items', 'id'], ['marks', 'key'], ['notes', 'date']]) {
    const theirs = new Map((remote?.[store] || []).map((r) => [r[k], r]));
    if (local[store].some((r) => newer(r, theirs.get(r[k])))) return true;
  }
  const ids = new Set((remote?.events || []).map((e) => e.id));
  return local.events.some((e) => !ids.has(e.id));
}

async function restore(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    const n = await mergeBackup(JSON.parse(await file.text()));
    toast(n ? `Restored ${n} record${n === 1 ? '' : 's'}` : 'Nothing new in that backup');
    render();
    scheduleSync(0);
  } catch (e) {
    toast(e.message || 'Could not read that file');
  }
}

// ---------- sync (private GitHub repo) ----------
// Pull the remote file, merge it (newer updatedAt wins), then push if this device has anything the file lacks.
let syncing = null, syncAgain = false, syncTimer = null;

function scheduleSync(delay = 8000) {
  if (!S.meta.sync?.enabled) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

async function updateSync(patch) {
  if (S.meta.sync?.enabled) await setMeta('sync', { ...S.meta.sync, ...patch });
}

function runSync() {
  clearTimeout(syncTimer);
  syncTimer = null;
  const cfg = S.meta.sync;
  if (!cfg?.enabled) return Promise.resolve();
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    let changed = 0;
    try {
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        const { data, sha } = await pull(cfg);
        if (data) changed += await mergeBackup(data);
        const local = await rawSnapshot();
        if (data && !localAhead(local, data.raw)) { done = true; break; }
        const res = await push(cfg, { app: 'little-things', schema: 1, exported_at: now(), raw: local }, sha);
        done = !res.conflict;
      }
      if (!done) throw new Error('GitHub kept reporting a conflict; will retry.');
      await updateSync({ lastSyncAt: now(), lastError: null });
    } catch (e) {
      await updateSync({ lastError: e.message || String(e) });
    } finally {
      syncing = null;
      if (changed && S.view !== 'settings') render();
      refreshSyncCard();
      if (syncAgain) { syncAgain = false; scheduleSync(1000); }
    }
  })();
  return syncing;
}

function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

function syncCard() {
  const cfg = S.meta.sync;
  if (cfg?.enabled) {
    return `<section class="card" id="sync-card">
      <h2>Sync</h2>
      <p class="hint">Syncing with <b>${esc(cfg.repo)}</b> (${SYNC_FILE}).<br>
        ${syncing ? 'Syncing…' : cfg.lastSyncAt ? `Last synced ${ago(cfg.lastSyncAt)}.` : 'Not synced yet.'}
        ${cfg.lastError ? `<br><span class="err">${esc(cfg.lastError)}</span>` : ''}</p>
      <div class="btns">
        <button class="btn" data-act="sync-now">Sync now</button>
        <button class="btn subtle" data-act="sync-off">Disconnect</button>
      </div>
    </section>`;
  }
  return `<section class="card" id="sync-card">
    <h2>Sync</h2>
    <p class="hint">Keep a copy in a private GitHub repo and merge changes from your other devices.</p>
    <form id="sync-form" class="fields">
      <label>Private repo <input name="repo" value="${esc(cfg?.repo || 'travissaylor/little-things-data')}" autocapitalize="off" autocorrect="off" spellcheck="false" required></label>
      <label>Fine-grained token <input name="token" type="password" autocomplete="off" placeholder="github_pat_…" required>
        <small>Repository access: only this repo. Permissions: Contents read and write. Stored on this device only.</small></label>
      <button class="btn primary">Connect</button>
    </form>
  </section>`;
}

function refreshSyncCard() {
  const el = $('#sync-card');
  if (el && !el.contains(document.activeElement)) el.outerHTML = syncCard();
  if (S.view === 'week') { const nag = $('.nag'); const html = backupNag(); if (nag) nag.outerHTML = html || ''; }
}

async function connectSync(form) {
  const cfg = { enabled: true, repo: form.repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, ''), token: form.token.value.trim() };
  const btn = form.querySelector('button');
  btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    await checkRepo(cfg);
  } catch (e) {
    toast(e.message);
    btn.disabled = false; btn.textContent = 'Connect';
    return;
  }
  await setMeta('sync', cfg);
  render();
  await runSync();
  toast(S.meta.sync?.lastError ? 'Connected, but sync failed' : 'Synced');
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2500);
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act], [data-view]');
  if (!el) return;
  if (el.dataset.view) { S.view = el.dataset.view; render(); window.scrollTo(0, 0); return; }
  const { act } = el.dataset;
  if (act === 'toggle') {
    const done = await toggle(el.dataset.kind, el.dataset.period, el.dataset.item);
    el.setAttribute('aria-pressed', String(done));
  } else if (act === 'prev' || act === 'next') {
    S.week = addDays(S.week, act === 'prev' ? -7 : 7); render();
  } else if (act === 'today') {
    S.week = mondayOf(today()); render();
  } else if (act === 'note') openNoteDialog(el.dataset.date);
  else if (act === 'add-item') openItemDialog(null, el.dataset.kind);
  else if (act === 'edit-item') openItemDialog(el.dataset.item);
  else if (act === 'up' || act === 'down') { await move(el.dataset.item, act === 'up' ? -1 : 1); render(); }
  else if (act === 'backup') await doBackup();
  else if (act === 'csv-checks') await exportChecks();
  else if (act === 'csv-notes') await exportNotes();
  else if (act === 'stats-all') { S.statsAll = !S.statsAll; render(); }
  else if (act === 'sync-now') { const p = runSync(); refreshSyncCard(); await p; toast(S.meta.sync?.lastError ? 'Sync failed' : 'Synced'); }
  else if (act === 'sync-off') {
    if (confirm('Stop syncing on this device? Local data stays; the token is removed.')) { await setMeta('sync', null); render(); }
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'sync-form') { e.preventDefault(); connectSync(e.target); }
});
document.addEventListener('change', (e) => { if (e.target.dataset.act === 'restore') restore(e.target); });

// Swipe left/right on the week view to change weeks.
let touch = null;
view.addEventListener('touchstart', (e) => { if (S.view === 'week' && e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
view.addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 70 && Math.abs(dy) < 40) { S.week = addDays(S.week, dx < 0 ? 7 : -7); render(); }
});

// When the app comes back after midnight, move "today" (and this week) forward.
document.addEventListener('visibilitychange', () => {
  // Leaving the app: flush a pending sync now. Returning: pick up changes from other devices.
  if (document.visibilityState === 'hidden') { if (syncTimer) runSync(); return; }
  runSync();
  if (S.shownToday === today()) return;
  if (S.week === mondayOf(S.shownToday)) S.week = mondayOf(today());
  render();
});

// ---------- start ----------
(async () => {
  try {
    await load();
  } catch (e) {
    view.innerHTML = `<p class="empty">Could not open storage: ${esc(e.message)}</p>`;
    return;
  }
  render();
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  runSync();
  addEventListener('online', () => runSync());
})();

// Exposed for debugging / tests.
window.LT = { S, buildBackup, mergeBackup, tidyRows, runSync };
