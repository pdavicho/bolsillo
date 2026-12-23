// Bolsillo — control de gastos personal. Todo vive en el iPhone (IndexedDB)
// y, si lo configuras, se sincroniza con tu hoja de Google Sheets vía Apps Script.
const VERSION = '1.3.0';

/* ---------- utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
const fmt = (n) => money.format(n || 0);
const fmtShort = (n) => new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n || 0);
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const parseAmount = (s) => {
  let t = String(s ?? '').replace(/[^\d.,-]/g, '');
  if (t.includes(',') && t.includes('.')) {
    // "1.234,56" o "1,234.56": el último separador es el decimal
    t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  } else t = t.replace(',', '.');
  const n = Math.round(parseFloat(t) * 100) / 100;
  return Number.isFinite(n) ? n : NaN;
};
function toast(msg, ms = 2400) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------- IndexedDB ---------- */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('bolsillo', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('movs', { keyPath: 'id' });
      d.createObjectStore('fotos', { keyPath: 'id' });
      d.createObjectStore('kv', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
// Modo demo (?demo) o navegador sin IndexedDB: datos en memoria, no se guardan
const DEMO = new URLSearchParams(location.search).has('demo') || window.BOLSILLO_DEMO === true;
let mem = null;
const useMemory = () => { mem = { movs: new Map(), fotos: new Map(), kv: new Map() }; };
const memKey = (store, val) => (store === 'kv' ? val.k : val.id);
const tx = (store, mode, fn) => mem ? Promise.resolve(fn({
  getAll: () => ({ result: [...mem[store].values()].map((v) => structuredClone(v)) }),
  get: (k) => ({ result: mem[store].has(k) ? structuredClone(mem[store].get(k)) : undefined }),
  put: (v) => { mem[store].set(memKey(store, v), structuredClone(v)); return { result: memKey(store, v) }; },
  delete: (k) => { mem[store].delete(k); return { result: undefined }; },
})).then((out) => (out && 'result' in out ? out.result : out)) : new Promise((res, rej) => {
  const t = db.transaction(store, mode); const s = t.objectStore(store);
  const out = fn(s);
  t.oncomplete = () => res(out && 'result' in out ? out.result : out);
  t.onerror = () => rej(t.error);
});
const dbAll = (store) => tx(store, 'readonly', (s) => s.getAll());
const dbGet = (store, key) => tx(store, 'readonly', (s) => s.get(key));
const dbPut = (store, val) => tx(store, 'readwrite', (s) => s.put(val));
const dbDel = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
const kvGet = async (k, def) => { const r = await dbGet('kv', k); return r ? r.v : def; };
const kvSet = (k, v) => dbPut('kv', { k, v });

/* ---------- categorías por defecto ---------- */
const PALETTE = ['#0f766e', '#2563eb', '#d97706', '#db2777', '#7c3aed', '#059669', '#dc2626', '#0891b2', '#ca8a04', '#4f46e5', '#ea580c', '#65a30d', '#9333ea', '#64748b'];
const DEFAULT_CATS = [
  ['🍽️', 'Alimentación', 'gasto'], ['🛒', 'Supermercado', 'gasto'], ['🚗', 'Transporte', 'gasto'],
  ['🏠', 'Vivienda', 'gasto'], ['💡', 'Servicios básicos', 'gasto'], ['📱', 'Internet y celular', 'gasto'],
  ['🩺', 'Salud', 'gasto'], ['📚', 'Educación', 'gasto'], ['🎬', 'Entretenimiento', 'gasto'],
  ['👕', 'Ropa', 'gasto'], ['💻', 'Tecnología', 'gasto'], ['💳', 'Deudas y tarjetas', 'gasto'],
  ['👨‍👩‍👧', 'Familia', 'gasto'], ['📦', 'Otros', 'gasto'],
  ['💼', 'Sueldo', 'ingreso'], ['🧑‍🏫', 'Docencia extra', 'ingreso'], ['🚀', 'Proyectos', 'ingreso'], ['➕', 'Otros ingresos', 'ingreso'],
].map(([emoji, nombre, tipo], i) => ({ id: uid(), emoji, nombre, tipo, presupuesto: 0, color: PALETTE[i % PALETTE.length], archivada: false }));

/* ---------- estado ---------- */
const state = {
  movs: [], cats: [], config: { url: '', token: '' }, lastSync: 0, conf: { meta_ahorro: 1000 },
  y: new Date().getFullYear(), m: new Date().getMonth(), // m: 0..11
  view: 'resumen', filter: 'todos', search: '',
};
// Ajustes que también viven en la pestaña Config de la hoja
const CONF_KEY = /^(meta_ahorro|saldo_inicial_\d{4}-\d{2}|meta_cumplida_\d{4}-\d{2})$/;
const CONF_INICIAL = { 'saldo_inicial_2026-12': 500, 'meta_cumplida_2026-12': 1 }; // lo que David pidió para diciembre
const ym = (y, m) => `${y}-${pad(m + 1)}`;
const saldoInicial = (y = state.y, m = state.m) => Number(state.conf['saldo_inicial_' + ym(y, m)]) || 0;
const metaCumplida = (y = state.y, m = state.m) => !!Number(state.conf['meta_cumplida_' + ym(y, m)]);
async function setConf(k, v) {
  state.conf[k] = v;
  const d = new Set(await kvGet('confDirty', [])); d.add(k);
  await kvSet('conf', state.conf); await kvSet('confDirty', [...d]);
}
// "1.000" se lee como mil, no como uno
const parseMoneyInput = (raw) => parseAmount(/^-?\$?\s*\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw);

const tipoDe = (v) => { const t = norm(String(v || '')); return t.startsWith('ing') ? 'ingreso' : t.startsWith('prest') ? 'prestamo' : 'gasto'; };
const CAT_PRESTAMO = { emoji: '🤝', nombre: 'Préstamo', color: '#7c3aed', tipo: 'prestamo' };
const catOf = (nombre, tipo) => tipo === 'prestamo' ? CAT_PRESTAMO : state.cats.find((c) => c.nombre === nombre && (!tipo || c.tipo === tipo))
  || { emoji: tipo === 'ingreso' ? '➕' : '📦', nombre: nombre || 'Sin categoría', color: '#64748b', tipo };
const monthKey = (y = state.y, m = state.m) => `${y}-${pad(m + 1)}`;
const activeMovs = () => state.movs.filter((x) => !x.borrado);
const movsOfMonth = (y, m) => { const k = monthKey(y, m); return activeMovs().filter((x) => x.fecha.startsWith(k)); };

/* ---------- navegación ---------- */
function go(view) {
  state.view = view;
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.go === view));
  $('#fab').classList.toggle('hidden', view === 'ajustes' || view === 'cats');
  window.scrollTo({ top: 0 });
  render();
}
function shiftMonth(d) {
  let m = state.m + d, y = state.y;
  if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
  state.m = m; state.y = y; render();
}

/* ---------- render ---------- */
function render() {
  const label = new Intl.DateTimeFormat('es-EC', { month: 'long', year: 'numeric' }).format(new Date(state.y, state.m, 1));
  $('#monthLabel').textContent = label;
  if (state.view === 'resumen') renderResumen();
  if (state.view === 'movs') renderMovs();
  if (state.view === 'cats') renderCats();
  if (state.view === 'ajustes') renderAjustes();
  renderSyncDot();
}

function sums(list) {
  let ingresos = 0, gastos = 0; const porCat = {};
  for (const x of list) {
    if (x.tipo === 'prestamo') continue; // un préstamo no es gasto ni ingreso
    if (x.tipo === 'ingreso') ingresos += x.monto;
    else { gastos += x.monto; porCat[x.categoria] = (porCat[x.categoria] || 0) + x.monto; }
  }
  return { ingresos, gastos, balance: ingresos - gastos, porCat };
}

function renderResumen() {
  const list = movsOfMonth(state.y, state.m);
  const s = sums(list);
  $('#sumIngresos').textContent = fmt(s.ingresos);
  $('#sumGastos').textContent = fmt(s.gastos);
  const saldo = saldoInicial();
  const mk = ym(state.y, state.m);
  const prestado = list.filter((x) => x.tipo === 'prestamo').reduce((a, x) => a + x.monto, 0);
  const devuelto = activeMovs().filter((x) => x.tipo === 'prestamo' && (x.devuelto || '').startsWith(mk)).reduce((a, x) => a + x.monto, 0);
  $('#sumBalance').textContent = fmt(saldo + s.balance - prestado + devuelto);
  const sub = [];
  if (saldo) sub.push(`Empezaste el mes con ${fmt(saldo)}`);
  if (prestado) sub.push(`prestaste ${fmt(prestado)}`);
  if (devuelto) sub.push(`te devolvieron ${fmt(devuelto)}`);
  const subTxt = sub.join(', ');
  $('#sumSaldoIni').textContent = subTxt ? subTxt.charAt(0).toUpperCase() + subTxt.slice(1) : '';
  $('#sumSaldoIni').classList.toggle('hidden', !sub.length);
  renderDeben();

  const now = new Date();
  renderMeta(s, now);

  // Presupuesto
  const isCurrent = now.getFullYear() === state.y && now.getMonth() === state.m;
  const daysInMonth = new Date(state.y, state.m + 1, 0).getDate();
  const day = isCurrent ? now.getDate() : daysInMonth;
  const gastoCats = state.cats.filter((c) => c.tipo === 'gasto' && !c.archivada);
  const totalBudget = gastoCats.reduce((a, c) => a + (c.presupuesto || 0), 0);
  const fill = $('#budgetFill');
  const pct = totalBudget ? (s.gastos / totalBudget) * 100 : 0;
  fill.style.width = Math.min(100, pct) + '%';
  fill.className = 'fill' + (pct > 100 ? ' over' : pct > 85 ? ' warn' : '');
  $('#todayMark').style.left = (isCurrent ? (day / daysInMonth) * 100 : 100) + '%';
  $('#todayMark').classList.toggle('hidden', !isCurrent || !totalBudget);
  const insight = [];
  if (totalBudget) {
    const left = totalBudget - s.gastos;
    $('#budgetLeft').textContent = `${fmtShort(s.gastos)} de ${fmtShort(totalBudget)}`;
    if (isCurrent) {
      const daysLeft = daysInMonth - day + 1;
      insight.push(left >= 0
        ? `Te quedan <b>${fmt(left)}</b> para ${daysLeft} ${daysLeft === 1 ? 'día' : 'días'}, unos <b>${fmt(left / daysLeft)}</b> por día.`
        : `Te pasaste del presupuesto por <b>${fmt(-left)}</b>.`);
    } else insight.push(left >= 0 ? `Cerraste ${fmt(left)} por debajo del presupuesto.` : `Cerraste ${fmt(-left)} por encima del presupuesto.`);
  } else {
    $('#budgetLeft').textContent = '';
    insight.push('Define cuánto quieres gastar por categoría en la pestaña <b>Presupuesto</b>.');
  }
  if (isCurrent && s.gastos > 0 && day >= 3) {
    const proj = (s.gastos / day) * daysInMonth;
    insight.push(`A este ritmo cerrarás el mes con unos <b>${fmtShort(proj)}</b> en gastos.`);
  }
  $('#insight').innerHTML = insight.join(' ');

  // Comparación con el mes anterior (mismo tramo de días si es el mes actual)
  const pm = state.m === 0 ? 11 : state.m - 1, py = state.m === 0 ? state.y - 1 : state.y;
  const prev = movsOfMonth(py, pm).filter((x) => x.tipo === 'gasto' && (!isCurrent || +x.fecha.slice(8, 10) <= day));
  const prevTotal = prev.reduce((a, x) => a + x.monto, 0);
  const prevName = new Intl.DateTimeFormat('es-EC', { month: 'short' }).format(new Date(py, pm, 1)).replace('.', '');
  if (prevTotal > 0 && s.gastos > 0) {
    const d = ((s.gastos - prevTotal) / prevTotal) * 100;
    $('#vsLastMonth').textContent = `${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}% vs. ${prevName}`;
  } else $('#vsLastMonth').textContent = '';

  // Dona y lista por categoría
  const rows = Object.entries(s.porCat).sort((a, b) => b[1] - a[1]);
  const svg = $('#donut');
  let off = 0, segs = `<circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--line)" stroke-width="5"></circle>`;
  for (const [nombre, v] of rows) {
    const p = (v / s.gastos) * 100; const c = catOf(nombre, 'gasto').color;
    segs += `<circle cx="21" cy="21" r="15.915" fill="none" stroke="${c}" stroke-width="5" stroke-dasharray="${Math.max(0, p - 0.6)} ${100 - p + 0.6}" stroke-dashoffset="${-off}"></circle>`;
    off += p;
  }
  svg.innerHTML = segs;
  $('#donutTotal').textContent = fmtShort(s.gastos);

  const withBudget = gastoCats.filter((c) => c.presupuesto > 0 && !s.porCat[c.nombre]).map((c) => [c.nombre, 0]);
  const all = [...rows, ...withBudget];
  $('#catList').innerHTML = all.length ? all.map(([nombre, v]) => {
    const c = catOf(nombre, 'gasto'); const b = c.presupuesto || 0; const p = b ? (v / b) * 100 : 0;
    const sub = b ? `${fmtShort(v)} de ${fmtShort(b)}${p > 100 ? ' · excedido' : ''}` : `${((v / (s.gastos || 1)) * 100).toFixed(0)}% del gasto`;
    return `<li data-cat="${esc(nombre)}" class="tap">
      <div class="cat-row"><div class="emoji" style="background:${c.color}22">${esc(c.emoji)}</div>
        <div class="name">${esc(nombre)}<div class="sub">${sub}</div></div><div class="amt">${fmt(v)}</div></div>
      ${b ? `<div class="bar"><div class="fill${p > 100 ? ' over' : p > 85 ? ' warn' : ''}" style="width:${Math.min(100, p)}%;${p <= 85 ? `background:${c.color}` : ''}"></div></div>` : ''}
    </li>`;
  }).join('') : `<li class="empty">Aún no hay gastos este mes.<br>Toca <b>+</b> para registrar el primero.</li>`;

  const recent = [...list].sort(byDateDesc).slice(0, 5);
  $('#recentList').innerHTML = recent.length ? recent.map(movItem).join('') : '<li class="empty">Sin movimientos</li>';
}

const byDateDesc = (a, b) => (b.fecha.localeCompare(a.fecha)) || (b.creado - a.creado);
function movItem(x) {
  const c = catOf(x.categoria, x.tipo);
  const sign = x.tipo === 'ingreso' ? '+' : '−';
  if (x.tipo === 'prestamo') {
    const estado = x.devuelto ? `Te lo devolvió el ${x.devuelto.slice(8, 10)}/${x.devuelto.slice(5, 7)}` : 'Te debe';
    return `<li class="tap" data-id="${x.id}">
    <div class="emoji" style="background:${c.color}22">${c.emoji}</div>
    <div class="info"><div class="desc">Préstamo a ${esc(x.persona || 'alguien')}</div>
      <div class="meta">${estado} · ${esc(x.metodo || '')}${x.descripcion && !/^Préstamo a /.test(x.descripcion) ? ' · ' + esc(x.descripcion) : ''}</div></div>
    <div class="amt prestamo${x.devuelto ? ' devuelto' : ''}">${fmt(x.monto)}</div></li>`;
  }
  const icons = (x.fotoId || x.comprobanteUrl ? ' 📎' : '') + (x.pendiente && state.config.url ? ' <span class="pend" title="Por sincronizar">●</span>' : '');
  return `<li class="tap" data-id="${x.id}">
    <div class="emoji" style="background:${c.color}22">${esc(c.emoji)}</div>
    <div class="info"><div class="desc">${esc(x.descripcion || x.categoria)}${icons}</div>
      <div class="meta">${esc(x.categoria)} · ${esc(x.metodo || '')}${x.origen === 'claude' ? ' · <span class="by-claude">registrado por Claude</span>' : ''}</div></div>
    <div class="amt ${x.tipo}">${sign}${fmt(x.monto)}</div></li>`;
}

function renderDeben() {
  const pend = activeMovs().filter((x) => x.tipo === 'prestamo' && !x.devuelto).sort((a, b) => a.fecha.localeCompare(b.fecha));
  $('#debenCard').classList.toggle('hidden', !pend.length);
  if (!pend.length) return;
  $('#debenTotal').textContent = fmt(pend.reduce((a, x) => a + x.monto, 0));
  $('#debenList').innerHTML = pend.map((x) => `<li class="deben-row">
    <div class="emoji" style="background:#7c3aed22">🤝</div>
    <div class="info tap" data-id="${x.id}"><div class="desc">${esc(x.persona || 'Sin nombre')}</div>
      <div class="meta">${fmt(x.monto)} · desde el ${x.fecha.slice(8, 10)}/${x.fecha.slice(5, 7)}${x.descripcion && !/^Préstamo a /.test(x.descripcion) ? ' · ' + esc(x.descripcion) : ''}</div></div>
    <button class="btn-mini" data-devolver="${x.id}">Devuelto</button></li>`).join('');
}

async function marcarDevuelto(id) {
  const x = state.movs.find((m) => m.id === id); if (!x) return;
  Object.assign(x, { devuelto: todayStr(), actualizado: Date.now(), pendiente: true });
  await putMov(x);
  toast(`${x.persona || 'El préstamo'}: marcado como devuelto`);
  render(); scheduleSync();
}

function renderMovs() {
  let list = movsOfMonth(state.y, state.m);
  const f = state.filter;
  if (f === 'gasto' || f === 'ingreso' || f === 'prestamo') list = list.filter((x) => x.tipo === f);
  if (f === 'sinfoto') list = list.filter((x) => x.tipo === 'gasto' && !x.fotoId && !x.comprobanteUrl);
  const q = norm(state.search);
  if (q) list = list.filter((x) => norm(`${x.descripcion} ${x.categoria} ${x.metodo} ${x.monto} ${x.persona || ''}`).includes(q));
  list.sort(byDateDesc);
  if (!list.length) { $('#movGroups').innerHTML = '<div class="empty">No hay movimientos que coincidan.</div>'; return; }
  const groups = {};
  for (const x of list) (groups[x.fecha] ||= []).push(x);
  const dfmt = new Intl.DateTimeFormat('es-EC', { weekday: 'long', day: 'numeric', month: 'short' });
  $('#movGroups').innerHTML = Object.entries(groups).map(([fecha, xs]) => {
    const [y, m, d] = fecha.split('-').map(Number);
    const net = xs.reduce((a, x) => a + (x.tipo === 'ingreso' ? x.monto : -x.monto), 0);
    return `<div class="day-head"><span>${dfmt.format(new Date(y, m - 1, d))}</span><span>${net >= 0 ? '+' : '−'}${fmt(Math.abs(net))}</span></div>
      <div class="card" style="margin-top:4px;padding:4px 14px"><ul class="mov-list">${xs.map(movItem).join('')}</ul></div>`;
  }).join('');
}

function renderCats() {
  const used = new Set(state.movs.filter((x) => !x.borrado).map((x) => x.categoria));
  const cats = state.cats.filter((c) => !c.archivada).sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'gasto' ? -1 : 1));
  const total = cats.filter((c) => c.tipo === 'gasto').reduce((a, c) => a + (c.presupuesto || 0), 0);
  $('#editCats').innerHTML = cats.map((c) => `<li data-id="${c.id}">
      <div class="emoji" style="background:${c.color}22">${esc(c.emoji)}</div>
      <div class="name">${esc(c.nombre)}<span class="tipo">${c.tipo === 'gasto' ? 'Gasto' : 'Ingreso'}${used.has(c.nombre) ? '' : ' · sin uso'}</span></div>
      ${c.tipo === 'gasto' ? `<input class="budget" inputmode="decimal" placeholder="Sin límite" value="${c.presupuesto ? c.presupuesto : ''}" aria-label="Presupuesto de ${esc(c.nombre)}">` : ''}
      <button class="del" aria-label="Quitar ${esc(c.nombre)}">×</button></li>`).join('')
    + `<li><div class="name"><b>Total mensual de gastos</b></div><b>${fmt(total)}</b></li>`;
}

function renderMeta(s, now) {
  const meta = state.conf.meta_ahorro || 0;
  $('#metaCard').classList.toggle('hidden', !meta);
  if (!meta) return;
  const isCurrent = now.getFullYear() === state.y && now.getMonth() === state.m;
  const isFuture = state.y > now.getFullYear() || (state.y === now.getFullYear() && state.m > now.getMonth());
  const ahorro = s.ingresos - s.gastos;
  if (metaCumplida()) {
    $('#metaHead').textContent = 'Cumplida';
    $('#metaFill').style.width = '100%';
    $('#metaInsight').innerHTML = isCurrent
      ? 'La meta de este mes ya está cumplida. Desde el próximo mes se mide con tus ingresos menos tus gastos.'
      : 'Meta cumplida este mes.';
    return;
  }
  $('#metaHead').textContent = `${fmtShort(Math.max(0, ahorro))} de ${fmtShort(meta)}`;
  $('#metaFill').style.width = Math.max(0, Math.min(100, (ahorro / meta) * 100)) + '%';
  let txt;
  if (isCurrent || isFuture) {
    const daysInMonth = new Date(state.y, state.m + 1, 0).getDate();
    const daysLeft = isCurrent ? daysInMonth - now.getDate() + 1 : daysInMonth;
    if (!s.ingresos) txt = 'Aún no hay ingresos registrados este mes. Cuando entren, verás cuánto puedes gastar sin bajar de la meta.';
    else if (ahorro >= meta) {
      const margen = ahorro - meta;
      txt = margen > 0
        ? `Vas en la meta. Puedes gastar hasta <b>${fmt(margen)}</b> más este mes, unos <b>${fmt(margen / daysLeft)}</b> por día, y seguir ahorrando ${fmtShort(meta)}.`
        : 'Estás justo en la meta: cualquier gasto más este mes la baja.';
    } else txt = `Te faltan <b>${fmt(meta - ahorro)}</b> para la meta con los ingresos registrados hasta hoy. Cada gasto que evites de aquí a fin de mes te acerca.`;
  } else {
    txt = ahorro >= meta ? `Cumpliste la meta: ahorraste <b>${fmt(ahorro)}</b>.`
      : `Ahorraste <b>${fmt(ahorro)}</b>. Te faltaron ${fmt(meta - ahorro)} para la meta.`;
  }
  $('#metaInsight').innerHTML = txt;
}

function renderAjustes() {
  const meta = state.conf.meta_ahorro || 0;
  if (document.activeElement !== $('#cfgMeta')) $('#cfgMeta').value = String(meta);
  $('#mesAjuste').textContent = new Intl.DateTimeFormat('es-EC', { month: 'long', year: 'numeric' }).format(new Date(state.y, state.m, 1));
  if (document.activeElement !== $('#cfgSaldo')) $('#cfgSaldo').value = saldoInicial() ? String(saldoInicial()) : '';
  $('#cfgCumplida').checked = metaCumplida();
  if (document.activeElement !== $('#cfgUrl')) $('#cfgUrl').value = state.config.url || '';
  if (document.activeElement !== $('#cfgToken')) $('#cfgToken').value = state.config.token || '';
  $('#appVersion').textContent = VERSION;
  const pend = state.movs.filter((x) => x.pendiente).length;
  $('#syncInfo').textContent = state.config.url
    ? `${state.lastSync ? 'Última sincronización: ' + new Date(state.lastSync).toLocaleString('es-EC') + '. ' : 'Aún no se ha sincronizado. '}${pend ? pend + ' por enviar.' : 'Todo al día.'}`
    : 'Sin configurar: los datos solo están en este iPhone.';
}

function renderSyncDot() {
  const dot = $('#syncDot');
  dot.className = 'sync-dot';
  if (!state.config.url) return;
  if (sync.error) dot.classList.add('error');
  else if (state.movs.some((x) => x.pendiente) || sync.running) dot.classList.add('pending');
  else dot.classList.add('ok');
}

/* ---------- formulario ---------- */
const form = { id: null, tipo: 'gasto', categoria: null, fotoBlob: null, fotoQuitada: false, existingFoto: null };
function openForm(mov) {
  form.id = mov?.id || null;
  form.tipo = mov?.tipo || 'gasto';
  form.categoria = mov?.categoria || null;
  form.fotoBlob = null; form.fotoQuitada = false; form.existingFoto = null;
  $('#formTitle').textContent = mov ? 'Editar movimiento' : 'Nuevo movimiento';
  $('#fMonto').value = mov ? String(mov.monto).replace('.', ',') : '';
  const isCurrent = new Date().getFullYear() === state.y && new Date().getMonth() === state.m;
  $('#fFecha').value = mov?.fecha || (isCurrent ? todayStr() : `${monthKey()}-01`);
  $('#fMetodo').value = mov?.metodo || 'Transferencia';
  $('#fDesc').value = mov?.descripcion || '';
  $('#fPersona').value = mov?.persona || '';
  $('#fDevuelto').checked = !!mov?.devuelto;
  $('#fFoto').value = '';
  $('#deleteMov').classList.toggle('hidden', !mov);
  setThumb(null);
  if (mov?.fotoId) dbGet('fotos', mov.fotoId).then((f) => { if (f && form.id === mov.id) { form.existingFoto = f.blob; setThumb(f.blob); } });
  else if (mov?.comprobanteUrl) setThumb(null, mov.comprobanteUrl);
  setTipo(form.tipo);
  $('#sheet').classList.add('open'); $('#sheetBackdrop').classList.add('open');
  if (!mov) setTimeout(() => $('#fMonto').focus(), 260);
}
function closeForm() { $('#sheet').classList.remove('open'); $('#sheetBackdrop').classList.remove('open'); document.activeElement?.blur(); }
function setTipo(t) {
  form.tipo = t;
  $$('#tipoSeg button').forEach((b) => b.classList.toggle('active', b.dataset.tipo === t));
  const esPrestamo = t === 'prestamo';
  $('#catGrid').classList.toggle('hidden', esPrestamo);
  $('#personaField').classList.toggle('hidden', !esPrestamo);
  $('#devueltoField').classList.toggle('hidden', !esPrestamo);
  if (esPrestamo) { form.categoria = 'Préstamo'; return; }
  if (form.categoria === 'Préstamo') form.categoria = null;
  const cats = state.cats.filter((c) => c.tipo === t && (!c.archivada || c.nombre === form.categoria));
  if (!cats.some((c) => c.nombre === form.categoria)) form.categoria = cats[0]?.nombre || null;
  $('#catGrid').innerHTML = cats.map((c) => `<button type="button" data-cat="${esc(c.nombre)}" class="${c.nombre === form.categoria ? 'active' : ''}"><span class="e">${esc(c.emoji)}</span>${esc(c.nombre)}</button>`).join('');
}
let thumbUrl = null;
function setThumb(blob, remoteUrl) {
  if (thumbUrl) URL.revokeObjectURL(thumbUrl), (thumbUrl = null);
  const wrap = $('#fThumbWrap');
  if (blob) { thumbUrl = URL.createObjectURL(blob); $('#fThumb').src = thumbUrl; wrap.classList.remove('hidden'); wrap.dataset.remote = ''; }
  else if (remoteUrl) { $('#fThumb').removeAttribute('src'); $('#fThumb').alt = '📎 En Drive'; wrap.classList.remove('hidden'); wrap.dataset.remote = remoteUrl; }
  else { $('#fThumb').removeAttribute('src'); wrap.classList.add('hidden'); wrap.dataset.remote = ''; }
}

async function compressImage(file, maxSide = 1400, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(img, 0, 0, w, h);
    return await new Promise((res) => cv.toBlob(res, 'image/jpeg', quality));
  } finally { URL.revokeObjectURL(url); }
}

async function saveForm(e) {
  e.preventDefault();
  const monto = parseAmount($('#fMonto').value);
  if (!(monto > 0)) { toast('Escribe un monto válido'); $('#fMonto').focus(); return; }
  const esPrestamo = form.tipo === 'prestamo';
  const persona = $('#fPersona').value.trim();
  if (esPrestamo && !persona) { toast('Escribe a quién le prestaste'); $('#fPersona').focus(); return; }
  if (!esPrestamo && !form.categoria) { toast('Elige una categoría'); return; }
  const now = Date.now();
  const prev = form.id ? state.movs.find((x) => x.id === form.id) : null;
  const mov = {
    ...(prev || { id: uid(), creado: now, origen: 'app', fotoId: null, comprobanteUrl: '', borrado: false }),
    fecha: $('#fFecha').value || todayStr(), tipo: form.tipo, monto, categoria: form.categoria,
    descripcion: $('#fDesc').value.trim(), metodo: $('#fMetodo').value, actualizado: now, pendiente: true,
    persona: esPrestamo ? persona : '',
    devuelto: esPrestamo && $('#fDevuelto').checked ? (prev?.devuelto || todayStr()) : '',
  };
  if (esPrestamo) mov.categoria = 'Préstamo';
  if (form.fotoBlob) {
    await dbPut('fotos', { id: mov.id, blob: form.fotoBlob, subida: false });
    mov.fotoId = mov.id; mov.comprobanteUrl = '';
  } else if (form.fotoQuitada) {
    if (mov.fotoId) await dbDel('fotos', mov.fotoId);
    mov.fotoId = null; mov.comprobanteUrl = '';
  }
  await putMov(mov);
  closeForm();
  toast(prev ? 'Movimiento actualizado' : `${{ gasto: 'Gasto', ingreso: 'Ingreso', prestamo: 'Préstamo' }[mov.tipo]} de ${fmt(monto)} guardado`);
  if (mov.fecha.slice(0, 7) !== monthKey()) { const [y, m] = mov.fecha.split('-').map(Number); state.y = y; state.m = m - 1; }
  render(); scheduleSync();
}
async function deleteCurrent() {
  const mov = state.movs.find((x) => x.id === form.id); if (!mov) return;
  if (!confirm('¿Eliminar este movimiento?')) return;
  Object.assign(mov, { borrado: true, actualizado: Date.now(), pendiente: true });
  await putMov(mov);
  if (mov.fotoId) await dbDel('fotos', mov.fotoId);
  closeForm(); toast('Movimiento eliminado'); render(); scheduleSync();
}
async function putMov(mov) {
  await dbPut('movs', mov);
  const i = state.movs.findIndex((x) => x.id === mov.id);
  if (i >= 0) state.movs[i] = mov; else state.movs.push(mov);
}

/* ---------- categorías ---------- */
async function saveCats() { await kvSet('cats', state.cats); await kvSet('catsDirty', true); }
async function ensureCategory(nombre, tipo) {
  if (!nombre || state.cats.some((c) => c.nombre === nombre && c.tipo === tipo)) return;
  state.cats.push({ id: uid(), emoji: tipo === 'ingreso' ? '➕' : '🏷️', nombre, tipo, presupuesto: 0, color: PALETTE[state.cats.length % PALETTE.length], archivada: false });
  await saveCats();
}
function matchCategory(raw, tipo) {
  const n = norm(raw);
  const cands = state.cats.filter((c) => c.tipo === tipo);
  return cands.find((c) => norm(c.nombre) === n) || cands.find((c) => n && (norm(c.nombre).startsWith(n) || n.startsWith(norm(c.nombre)))) || null;
}

/* ---------- sincronización con Google Sheets ---------- */
async function callApi(payload) {
  const r = await fetch(state.config.url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // evita la petición previa de CORS
    body: JSON.stringify({ token: state.config.token, ...payload }),
  });
  const txt = await r.text();
  let data; try { data = JSON.parse(txt); } catch { throw new Error('La URL no respondió como la app web de la hoja. Revisa que termine en /exec.'); }
  if (!data.ok) throw new Error(data.error || 'Error desconocido');
  return data;
}
const blobToBase64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
const toRow = (x) => ({ id: x.id, fecha: x.fecha, tipo: x.tipo, monto: x.monto, categoria: x.categoria, descripcion: x.descripcion, metodo: x.metodo, comprobante_url: x.comprobanteUrl || '', origen: x.origen || 'app', creado: x.creado, actualizado: x.actualizado, borrado: !!x.borrado, persona: x.persona || '', devuelto: x.devuelto || '' });

let syncTimer;
function scheduleSync(ms = 1500) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync({ silent: true }), ms); }
async function sync({ silent = false } = {}) {
  if (!state.config.url || !state.config.token) { if (!silent) toast('Primero configura la URL y la clave'); return; }
  if (!navigator.onLine) { if (!silent) toast('Sin conexión: se enviará cuando vuelvas a tener internet'); return; }
  if (sync.running) { sync.again = true; return; }
  sync.running = true; sync.error = null; renderSyncDot();
  try {
    // 1) Fotos pendientes, una por una
    const fotos = (await dbAll('fotos')).filter((f) => !f.subida);
    for (const f of fotos) {
      const mov = state.movs.find((x) => x.id === f.id);
      if (!mov || mov.borrado) continue;
      const r = await callApi({ action: 'foto', id: f.id, fecha: mov.fecha, mime: f.blob.type || 'image/jpeg', data: await blobToBase64(f.blob) });
      f.subida = true; await dbPut('fotos', f);
      const cur = state.movs.find((x) => x.id === f.id);
      if (cur) { cur.comprobanteUrl = r.url; cur.pendiente = true; await putMov(cur); }
    }
    // 2) Movimientos pendientes + categorías; la respuesta trae todas las filas de la hoja
    const pend = state.movs.filter((x) => x.pendiente);
    const sent = new Map(pend.map((x) => [x.id, x.actualizado]));
    const catsDirty = await kvGet('catsDirty', true);
    const confDirty = await kvGet('confDirty', []);
    const confSent = {};
    confDirty.forEach((k) => { if (k in state.conf) confSent[k] = state.conf[k]; });
    const r = await callApi({ action: 'sync', movimientos: pend.map(toRow), categorias: catsDirty ? state.cats : null,
      config: Object.keys(confSent).length ? confSent : null });
    if (catsDirty) await kvSet('catsDirty', false);
    // Config: se da por guardado lo que la hoja devuelve igual; lo demás que venga de la hoja se adopta
    const remote = r.config || {};
    const still = new Set(await kvGet('confDirty', []));
    for (const k of Object.keys(confSent)) {
      if (k in remote && Number(remote[k]) === Number(confSent[k]) && state.conf[k] === confSent[k]) still.delete(k);
    }
    let confChanged = false;
    for (const [k, v] of Object.entries(remote)) {
      const n = Number(v);
      if (!CONF_KEY.test(k) || still.has(k) || !isFinite(n) || state.conf[k] === n) continue;
      state.conf[k] = n; confChanged = true;
    }
    await kvSet('confDirty', [...still]);
    if (confChanged) await kvSet('conf', state.conf);
    // 3) Mezclar lo que viene de la hoja (filas que añadiste tú o Claude, o ediciones hechas allí)
    for (const row of r.movimientos || []) {
      const local = state.movs.find((x) => x.id === row.id);
      const remote = {
        id: row.id, fecha: row.fecha, tipo: tipoDe(row.tipo), monto: Number(row.monto) || 0,
        persona: row.persona || '', devuelto: /^\d{4}-\d{2}-\d{2}$/.test(row.devuelto || '') ? row.devuelto : '',
        categoria: row.categoria || 'Otros', descripcion: row.descripcion || '', metodo: row.metodo || 'Otro',
        comprobanteUrl: row.comprobante_url || '', origen: row.origen || 'hoja', creado: Number(row.creado) || Date.now(),
        actualizado: Number(row.actualizado) || 0, borrado: row.borrado === true || String(row.borrado).toUpperCase() === 'TRUE',
      };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(remote.fecha)) continue;
      if (!local) {
        if (remote.tipo !== 'prestamo') await ensureCategory(remote.categoria, remote.tipo);
        await putMov({ ...remote, fotoId: null, pendiente: false });
      } else if (remote.actualizado > local.actualizado && !(local.pendiente && sent.get(local.id) !== local.actualizado)) {
        if (remote.tipo !== 'prestamo') await ensureCategory(remote.categoria, remote.tipo);
        await putMov({ ...local, ...remote, fotoId: local.fotoId, pendiente: false });
      }
    }
    for (const x of state.movs) {
      if (x.pendiente && sent.get(x.id) === x.actualizado) { x.pendiente = false; await dbPut('movs', x); }
    }
    state.lastSync = Date.now(); await kvSet('lastSync', state.lastSync);
    if (!silent) toast('Sincronizado con tu hoja ✓');
  } catch (err) {
    sync.error = err; if (!silent) toast('No se pudo sincronizar: ' + err.message, 4000);
    console.error(err);
  } finally {
    sync.running = false; render();
    if (sync.again) { sync.again = false; scheduleSync(500); }
  }
}

/* ---------- pegar movimientos (desde Claude) ---------- */
let pasteParsed = [];
function parseDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}
function parsePaste(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const p = line.split(/\s*[;|\t]\s*/);
    const fecha = parseDate(p[0]);
    const t = norm(p[1]);
    const tipo = t.startsWith('i') ? 'ingreso' : 'gasto';
    const monto = parseAmount(p[2]);
    if (!fecha || !(monto > 0)) { out.push({ error: line }); continue; }
    const cat = matchCategory(p[3], tipo);
    const metodo = ['Transferencia', 'Débito', 'Tarjeta de crédito', 'Efectivo', 'Deuna', 'Otro'].find((x) => norm(x) === norm(p[5])) || (p[5] ? 'Otro' : 'Transferencia');
    const dup = activeMovs().some((x) => x.fecha === fecha && x.tipo === tipo && Math.abs(x.monto - monto) < 0.005);
    out.push({ fecha, tipo, monto, categoria: cat?.nombre || (tipo === 'ingreso' ? 'Otros ingresos' : 'Otros'), catOriginal: p[3] || '', descripcion: (p[4] || '').slice(0, 140), metodo, dup });
  }
  return out;
}
function renderPaste() {
  const ok = pasteParsed.filter((x) => !x.error && !x.dup);
  $('#pasteList').innerHTML = pasteParsed.map((x) => x.error
    ? `<li><div class="info"><div class="desc">⚠️ No entendí esta línea</div><div class="meta">${esc(x.error)}</div></div></li>`
    : `<li><div class="info"><div class="desc">${esc(x.descripcion || x.categoria)}${x.dup ? ' · ya registrado, se omite' : ''}</div>
       <div class="meta">${x.fecha} · ${esc(x.categoria)}${x.catOriginal && norm(x.catOriginal) !== norm(x.categoria) ? ` (pediste “${esc(x.catOriginal)}”)` : ''} · ${esc(x.metodo)}</div></div>
       <div class="amt ${x.tipo}">${x.tipo === 'ingreso' ? '+' : '−'}${fmt(x.monto)}</div></li>`).join('');
  const btn = $('#pasteConfirm');
  btn.textContent = `Agregar ${ok.length} ${ok.length === 1 ? 'movimiento' : 'movimientos'}`;
  btn.classList.toggle('hidden', !ok.length);
}
async function confirmPaste() {
  const ok = pasteParsed.filter((x) => !x.error && !x.dup);
  const now = Date.now();
  for (const [i, x] of ok.entries()) {
    await putMov({ id: uid(), fecha: x.fecha, tipo: x.tipo, monto: x.monto, categoria: x.categoria, descripcion: x.descripcion, metodo: x.metodo,
      fotoId: null, comprobanteUrl: '', origen: 'claude', creado: now + i, actualizado: now + i, borrado: false, pendiente: true });
  }
  pasteParsed = []; $('#pasteBox').value = ''; renderPaste();
  toast(`${ok.length} ${ok.length === 1 ? 'movimiento agregado' : 'movimientos agregados'}`);
  scheduleSync(300);
}

/* ---------- respaldo ---------- */
async function shareOrDownload(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s; // evita fórmulas al abrir en Excel
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
async function exportCsv() {
  const head = ['fecha', 'tipo', 'monto', 'categoria', 'descripcion', 'metodo', 'comprobante', 'origen', 'persona', 'devuelto'];
  const rows = activeMovs().sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map((x) => [x.fecha, x.tipo, x.monto.toFixed(2), x.categoria, x.descripcion, x.metodo, x.comprobanteUrl || (x.fotoId ? 'en el iPhone' : ''), x.origen, x.persona || '', x.devuelto || '']);
  const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
  await shareOrDownload(new Blob([csv], { type: 'text/csv' }), `gastos-${todayStr()}.csv`);
}
async function exportJson() {
  toast('Preparando respaldo…');
  const fotos = await dbAll('fotos');
  const fotosB64 = [];
  for (const f of fotos) fotosB64.push({ id: f.id, subida: f.subida, mime: f.blob.type, data: await blobToBase64(f.blob) });
  const data = { app: 'bolsillo', version: VERSION, fecha: new Date().toISOString(), movs: state.movs, cats: state.cats, fotos: fotosB64 };
  await shareOrDownload(new Blob([JSON.stringify(data)], { type: 'application/json' }), `bolsillo-respaldo-${todayStr()}.json`);
}
async function importJson(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'bolsillo' || !Array.isArray(data.movs)) throw new Error('No es un respaldo de Bolsillo');
    if (!confirm(`Restaurar ${data.movs.length} movimientos de ${String(data.fecha).slice(0, 10)}? Se combinan con los actuales.`)) return;
    for (const m of data.movs) {
      const local = state.movs.find((x) => x.id === m.id);
      if (!local || m.actualizado > local.actualizado) await putMov(m);
    }
    for (const c of data.cats || []) if (!state.cats.some((x) => x.nombre === c.nombre && x.tipo === c.tipo)) state.cats.push(c);
    await saveCats();
    for (const f of data.fotos || []) {
      const bin = Uint8Array.from(atob(f.data), (ch) => ch.charCodeAt(0));
      await dbPut('fotos', { id: f.id, subida: f.subida, blob: new Blob([bin], { type: f.mime || 'image/jpeg' }) });
    }
    toast('Respaldo restaurado'); render();
  } catch (e) { toast('No se pudo restaurar: ' + e.message, 4000); }
}

/* ---------- eventos ---------- */
function bind() {
  $('#prevMonth').onclick = () => shiftMonth(-1);
  $('#nextMonth').onclick = () => shiftMonth(1);
  $$('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
  $('#fab').onclick = () => openForm(null);
  $('#cancelForm').onclick = closeForm;
  $('#sheetBackdrop').onclick = closeForm;
  $('#sheet').onsubmit = saveForm;
  $('#deleteMov').onclick = deleteCurrent;
  $('#tipoSeg').onclick = (e) => { const b = e.target.closest('button'); if (b) setTipo(b.dataset.tipo); };
  $('#catGrid').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    form.categoria = b.dataset.cat; $$('#catGrid button').forEach((x) => x.classList.toggle('active', x === b));
  };
  $('#fFoto').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try { form.fotoBlob = await compressImage(file); form.fotoQuitada = false; setThumb(form.fotoBlob); }
    catch { toast('No pude leer esa imagen'); }
  };
  $('#fFotoQuitar').onclick = () => { form.fotoBlob = null; form.fotoQuitada = true; $('#fFoto').value = ''; setThumb(null); };
  $('#fThumb').onclick = () => {
    const remote = $('#fThumbWrap').dataset.remote;
    if (remote) return window.open(remote, '_blank');
    const b = form.fotoBlob || form.existingFoto; if (b) { $('#viewerImg').src = URL.createObjectURL(b); $('#viewer').classList.remove('hidden'); }
  };
  $('#viewer').onclick = () => { URL.revokeObjectURL($('#viewerImg').src); $('#viewer').classList.add('hidden'); };

  // listas de movimientos
  document.addEventListener('click', (e) => {
    const dev = e.target.closest('[data-devolver]');
    if (dev) { marcarDevuelto(dev.dataset.devolver); return; }
    const li = e.target.closest('.mov-list li[data-id], #debenList [data-id]'); if (!li) return;
    const mov = state.movs.find((x) => x.id === li.dataset.id); if (!mov) return;
    openForm(mov);
  });
  $('#catList').onclick = (e) => {
    const li = e.target.closest('li[data-cat]'); if (!li) return;
    state.search = li.dataset.cat; $('#search').value = state.search; go('movs');
  };
  $('#search').oninput = (e) => { state.search = e.target.value; renderMovs(); };
  $('#typeFilter').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    state.filter = b.dataset.f; $$('#typeFilter .chip').forEach((x) => x.classList.toggle('active', x === b)); renderMovs();
  };

  // categorías y presupuestos
  $('#editCats').addEventListener('change', async (e) => {
    const li = e.target.closest('li[data-id]'); if (!li || !e.target.classList.contains('budget')) return;
    const c = state.cats.find((x) => x.id === li.dataset.id);
    const v = parseAmount(e.target.value); c.presupuesto = v > 0 ? v : 0;
    await saveCats(); renderCats(); scheduleSync();
  });
  $('#editCats').addEventListener('click', async (e) => {
    if (!e.target.classList.contains('del')) return;
    const li = e.target.closest('li[data-id]'); const c = state.cats.find((x) => x.id === li.dataset.id);
    const used = state.movs.some((x) => !x.borrado && x.categoria === c.nombre);
    if (!confirm(used ? `“${c.nombre}” tiene movimientos. Se ocultará de la lista pero sus movimientos se conservan. ¿Continuar?` : `¿Quitar “${c.nombre}”?`)) return;
    if (used) c.archivada = true; else state.cats = state.cats.filter((x) => x !== c);
    await saveCats(); renderCats(); scheduleSync();
  });
  $('#addCat').onclick = async () => {
    const nombre = $('#newCatName').value.trim(); const tipo = $('#newCatType').value;
    if (!nombre) return toast('Escribe un nombre');
    const ex = state.cats.find((c) => norm(c.nombre) === norm(nombre) && c.tipo === tipo);
    if (ex) { ex.archivada = false; } else {
      state.cats.push({ id: uid(), emoji: $('#newCatEmoji').value.trim() || '🏷️', nombre, tipo, presupuesto: 0, color: PALETTE[state.cats.length % PALETTE.length], archivada: false });
    }
    $('#newCatName').value = ''; $('#newCatEmoji').value = '';
    await saveCats(); renderCats(); scheduleSync();
  };

  // ajustes
  $('#saveMeta').onclick = async () => {
    const raw = $('#cfgMeta').value.trim();
    const v = raw === '' ? 0 : parseMoneyInput(raw);
    if (!isFinite(v) || v < 0) return toast('Escribe un monto válido, por ejemplo 1000');
    const meta = Math.round(v * 100) / 100;
    await setConf('meta_ahorro', meta);
    $('#cfgMeta').blur();
    toast(meta ? `Meta guardada: ${fmt(meta)} al mes` : 'Meta quitada del Resumen');
    render(); scheduleSync(300);
  };
  $('#saveMes').onclick = async () => {
    const raw = $('#cfgSaldo').value.trim();
    const v = raw === '' ? 0 : parseMoneyInput(raw);
    if (!isFinite(v)) return toast('Escribe un monto válido, por ejemplo 500');
    const mes = ym(state.y, state.m);
    await setConf('saldo_inicial_' + mes, Math.round(v * 100) / 100);
    await setConf('meta_cumplida_' + mes, $('#cfgCumplida').checked ? 1 : 0);
    $('#cfgSaldo').blur();
    toast('Inicio del mes guardado');
    render(); scheduleSync(300);
  };
  $('#saveSync').onclick = async () => {
    const url = $('#cfgUrl').value.trim(); const token = $('#cfgToken').value.trim();
    if (url && !/^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/.test(url)) return toast('La URL debe ser la de la app web y terminar en /exec', 4000);
    const changed = url !== state.config.url;
    state.config = { url, token }; await kvSet('config', state.config);
    if (changed && url) {
      // Hoja nueva: enviar todo de nuevo
      for (const x of state.movs) { x.pendiente = true; await dbPut('movs', x); }
      for (const f of await dbAll('fotos')) { f.subida = false; await dbPut('fotos', f); }
      await kvSet('catsDirty', true);
      await kvSet('confDirty', Object.keys(state.conf));
    }
    if (url) await sync(); else render();
  };
  $('#pasteClipboard').onclick = async () => {
    try { $('#pasteBox').value = await navigator.clipboard.readText(); pasteParsed = parsePaste($('#pasteBox').value); renderPaste(); }
    catch { toast('Mantén presionado el recuadro y elige Pegar'); $('#pasteBox').focus(); }
  };
  $('#pastePreview').onclick = () => { pasteParsed = parsePaste($('#pasteBox').value); renderPaste(); if (!pasteParsed.length) toast('No hay líneas para revisar'); };
  $('#pasteConfirm').onclick = confirmPaste;
  $('#exportCsv').onclick = exportCsv;
  $('#exportJson').onclick = exportJson;
  $('#importJson').onchange = (e) => { const f = e.target.files[0]; if (f) importJson(f); e.target.value = ''; };

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { render(); scheduleSync(300); } });
  window.addEventListener('online', () => scheduleSync(300));
}

/* ---------- arranque ---------- */
function seedDemo() {
  const t = new Date(); const y = t.getFullYear(), m = t.getMonth(), d = t.getDate();
  const day = (off, mm = m) => { const x = new Date(y, mm, Math.max(1, d - off)); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
  const prevDay = (dd) => { const x = new Date(y, m - 1, dd); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
  const budgets = { 'Alimentación': 220, 'Supermercado': 300, 'Transporte': 120, 'Servicios básicos': 90, 'Internet y celular': 60, 'Entretenimiento': 80, 'Salud': 100 };
  state.cats.forEach((c) => { c.presupuesto = budgets[c.nombre] || 0; });
  const rows = [
    [day(12), 'ingreso', 1450, 'Sueldo', 'Pago quincena', 'Transferencia'],
    [day(0), 'gasto', 8.75, 'Alimentación', 'Almuerzo', 'Deuna'],
    [day(0), 'gasto', 3.5, 'Transporte', 'Bus y taxi', 'Efectivo'],
    [day(1), 'gasto', 64.3, 'Supermercado', 'Supermaxi', 'Débito', true],
    [day(1), 'gasto', 12, 'Entretenimiento', 'Cine', 'Tarjeta de crédito'],
    [day(2), 'gasto', 32.4, 'Servicios básicos', 'Luz eléctrica', 'Transferencia', true],
    [day(3), 'gasto', 25, 'Internet y celular', 'Plan celular', 'Transferencia', true],
    [day(4), 'gasto', 15.2, 'Alimentación', 'Cena familiar', 'Tarjeta de crédito'],
    [day(5), 'gasto', 48, 'Transporte', 'Gasolina', 'Débito'],
    [day(6), 'gasto', 38.9, 'Salud', 'Farmacia', 'Débito', true],
    [day(7), 'gasto', 92.15, 'Supermercado', 'Mercado y frutas', 'Transferencia'],
    [day(8), 'ingreso', 280, 'Proyectos', 'Consultoría', 'Transferencia'],
    [day(9), 'gasto', 45, 'Educación', 'Curso en línea', 'Tarjeta de crédito'],
    [day(10), 'gasto', 22.6, 'Alimentación', 'Almuerzos de la semana', 'Deuna'],
    [day(11), 'gasto', 55, 'Ropa', 'Zapatos', 'Tarjeta de crédito'],
    [prevDay(5), 'gasto', 210, 'Supermercado', 'Compras del mes', 'Débito'],
    [prevDay(8), 'gasto', 140, 'Alimentación', 'Comidas', 'Deuna'],
    [prevDay(12), 'gasto', 95, 'Transporte', 'Gasolina', 'Débito'],
    [prevDay(15), 'ingreso', 1450, 'Sueldo', 'Pago quincena', 'Transferencia'],
  ];
  const now = Date.now();
  state.movs = rows.map(([fecha, tipo, monto, categoria, descripcion, metodo, foto], i) => ({
    id: uid(), fecha, tipo, monto, categoria, descripcion, metodo, fotoId: null, comprobanteUrl: foto ? 'https://drive.google.com/' : '',
    origen: 'demo', creado: now - i * 1000, actualizado: now - i * 1000, borrado: false, pendiente: false }));
}

async function init() {
  if (DEMO) useMemory();
  else { try { db = await openDB(); } catch { useMemory(); setTimeout(() => toast('Este navegador no deja guardar datos: lo que registres se perderá al cerrar', 5000), 800); } }
  if (!mem && navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  state.movs = await dbAll('movs');
  state.cats = await kvGet('cats', null);
  if (!state.cats) { state.cats = DEFAULT_CATS; await saveCats(); }
  state.config = await kvGet('config', { url: '', token: '' });
  state.lastSync = await kvGet('lastSync', 0);
  state.conf = await kvGet('conf', null);
  if (!state.conf) { // viene de la versión 1.1, que guardaba solo la meta
    state.conf = { meta_ahorro: await kvGet('meta', 1000) };
    await kvSet('conf', state.conf);
    await kvSet('confDirty', (await kvGet('metaDirty', true)) ? ['meta_ahorro'] : []);
  }
  if (!DEMO && !(await kvGet('confInicial120', false))) {
    for (const [k, v] of Object.entries(CONF_INICIAL)) if (!(k in state.conf)) await setConf(k, v);
    await kvSet('confInicial120', true);
  }
  if (DEMO) { seedDemo(); document.body.classList.add('demo'); }
  bind(); go('resumen');
  if (DEMO) return toast('Modo demo: datos de ejemplo que no se guardan', 3500);
  scheduleSync(800);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
init().catch((e) => { document.body.innerHTML = `<p style="padding:30px">No se pudo abrir la base de datos local: ${esc(e.message)}</p>`; });
