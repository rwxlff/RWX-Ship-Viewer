#!/usr/bin/env node
'use strict';

/*
 * RWX CCU Update  (cron / GitHub Actions)
 * ---------------------------------------
 * Mantém os arquivos de histórico de CCU (gerados pelo RWX CCU Backfill)
 * atualizados. Roda periodicamente; só faz trabalho quando há novidade.
 *
 * Como funciona (eficiente — normalmente 1 requisição por execução):
 *   1. Busca a página /ccu do scorg.tools e lê o ID do snapshot MAIS RECENTE.
 *   2. Se for igual ao último visto (ccu-history/_sync.json), não há nada novo -> sai.
 *   3. Se mudou, varre o /ship-information de cada nave, reparseia o histórico
 *      completo (datas, eventos como Invictus/IAE, on-sale/off-sale, preços) e
 *      regrava os arquivos que mudaram. Atualiza o índice e o estado.
 *
 * O scorg monitora a RSI e rotula os eventos de CCU — por isso é a fonte do histórico.
 *
 * Saída: escreve em DATA_DIR (abaixo). O workflow do GitHub comita se houver mudança.
 * Código de saída 0 sempre (erros de rede não derrubam o job; tenta de novo na próxima).
 *
 * Requer Node 18+ (fetch nativo). Sem dependências.
 */

const fs = require('fs');
const path = require('path');

// ===================== CONFIG =====================
const BASE_URL = 'https://scorg.tools';
const CCU_PATH = '/ccu';
const INFO_PATH = '/ship-information_post';
const DATA_DIR = process.env.CCU_DATA_DIR || 'ccu-history'; // relativo à raiz do repo
const REQ_DELAY_MS = 300;          // atraso entre naves na varredura (gentil com o site)
const UA = 'RWX-CCU-Update/1.0 (github-actions, personal)';

const SHIPS_DIR = path.join(DATA_DIR, 'ships');
const INDEX_FILE = path.join(DATA_DIR, 'index.json');
const SYNC_FILE = path.join(DATA_DIR, '_sync.json');
const PRICES_FILE = path.join(DATA_DIR, 'prices.json'); // consulta rápida: { id: [msrp, warbond] } em USD

// ===================== HELPERS =====================
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const readJSON = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return def; } };
const writeJSON = (f, o) => fs.writeFileSync(f, JSON.stringify(o));
const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const num = s => { const t = String(s || '').replace(/[^\d]/g, ''); return t ? Number(t) : null; };
const toISO = d => { const m = d.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/); return (m && MONTHS[m[2]]) ? `${m[3]}-${MONTHS[m[2]]}-${m[1].padStart(2, '0')}` : null; };

// ===================== PARSERS (iguais ao backfill) =====================
function parseLatestSid(html) {
  const sel = html.match(/<select[^>]*name="sid"[^>]*>([\s\S]*?)<\/select>/);
  const body = sel ? sel[1] : html;
  const m = body.match(/<option[^>]*value="(\d+)"/); // 1ª opção = mais recente
  return m ? parseInt(m[1], 10) : null;
}
function parseShipList(html) {
  const ships = [];
  const strip = s => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#0;/g, '').replace(/&#39;/g, "'").trim();
  const rowRe = /<tr[^>]*id="ship-(\d+)"[^>]*>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = rowRe.exec(html))) {
    const id = parseInt(m[1], 10);
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/g; const cells = []; let c;
    while ((c = tdRe.exec(m[2]))) cells.push(c[1]);
    const name = strip(cells[1] || '');
    if (name) ships.push([id, name]);
  }
  return ships;
}
function parseStatuses(valueHtml) {
  const text = valueHtml.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const out = [];
  const a = text.match(/Available on sale:\s*\$?([\d,]+)/i);
  if (a) out.push({ type: 'available', price: num(a[1]) });
  if (/No longer on sale/i.test(text)) out.push({ type: 'no_longer' });
  // "valor inicial" (inclui naves nunca vendidas em CCU, ex.: Glaive, que só têm "Initial value: $X").
  // Só conta como 'introduced' quando NÃO há venda/warbond na mesma linha (senão já vira 'available').
  if (/Initial value/i.test(text) && !/Available on sale/i.test(text) && !/Warbond:/i.test(text)) { const iv = text.match(/Initial value:\s*\$?([\d,]+)/i); out.push({ type: 'introduced', price: iv ? num(iv[1]) : null }); }
  const w = text.match(/Warbond:\s*\$?([\d,]+)/i);
  if (w) out.push({ type: 'warbond', warbond: num(w[1]) });
  if (/Warbond ended/i.test(text)) out.push({ type: 'warbond_ended' });
  // mudança de preço do standard (ex.: "Price increased to $110" / "Price reduced to $100")
  const pc = text.match(/Price\s+(?:increased|reduced|changed|updated)\s+to\s*\$?([\d,]+)/i);
  if (pc) out.push({ type: 'price_change', price: num(pc[1]) });
  return out;
}
function parseShipInfo(html, id) {
  const labels = [...html.matchAll(/<div class="label[^"]*">([\s\S]*?)<\/div>/g)].map(m => m[1]);
  const values = [...html.matchAll(/<div class="value[^"]*">([\s\S]*?)<\/div>/g)].map(m => m[1]);
  const rec = { id, name: null, manufacturer: null, ingame_price: null, ccu_value: null, current_value: null, events: [] };
  for (let i = 0; i < Math.min(labels.length, values.length); i++) {
    const evM = labels[i].match(/<span class="events">([\s\S]*?)<\/span>/);
    const event = evM ? evM[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : null;
    const lbl = labels[i].replace(/<span class="events">[\s\S]*?<\/span>/, '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const valTxt = values[i].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const iso = toISO(lbl);
    if (iso) parseStatuses(values[i]).forEach(s => rec.events.push(Object.assign({ date: iso, event }, s)));
    else if (/Manufacturer:/i.test(lbl)) rec.manufacturer = valTxt;
    else if (/Model:/i.test(lbl)) rec.name = valTxt;
    else if (/In-game price:/i.test(lbl)) rec.ingame_price = num(valTxt);
    else if (/MSRP\/CCU Value:/i.test(lbl)) rec.ccu_value = num(valTxt);
    else if (/Current Value:/i.test(lbl)) rec.current_value = num(valTxt);
  }
  rec.events.reverse(); // mais antigo -> mais novo
  return rec;
}

// ===================== REDE (com csrf/cookie, como o backfill) =====================
let csrf = '', cookie = '';
async function fetchGet(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html' } });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + url);
  return r.text();
}
async function fetchShipInfo(id) {
  const body = 'ship_id=' + id + '&ccu=true' + (csrf ? '&csrf_token=' + encodeURIComponent(csrf) : '');
  const headers = { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'text/html' };
  if (cookie) headers['Cookie'] = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const r = await fetch(BASE_URL + INFO_PATH, { method: 'POST', headers, body });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' (ship ' + id + ')');
  return r.text();
}

function rebuildIndex() {
  const idx = [];
  try {
    for (const f of fs.readdirSync(SHIPS_DIR)) {
      if (!f.endsWith('.json')) continue;
      const d = readJSON(path.join(SHIPS_DIR, f), null);
      if (d && d.id != null && Array.isArray(d.events)) idx.push({ id: d.id, name: d.name, points: d.events.length });
    }
  } catch (e) {}
  idx.sort((a, b) => a.id - b.id);
  writeJSON(INDEX_FILE, idx);
}

// Consulta rápida de preços: { id: [msrp, warbond] } em USD (savings = msrp - warbond).
// msrp = preço padrão atual (current_value); warbond = último preço warbond conhecido.
function rebuildPrices() {
  const out = {};
  try {
    for (const f of fs.readdirSync(SHIPS_DIR)) {
      if (!f.endsWith('.json')) continue;
      const d = readJSON(path.join(SHIPS_DIR, f), null);
      if (!d || d.id == null) continue;
      const msrp = (d.current_value != null) ? d.current_value : (d.ccu_value != null ? d.ccu_value : null);
      if (msrp == null) continue;
      let warbond = null; // último evento com preço warbond (do mais novo para o mais antigo)
      if (Array.isArray(d.events)) {
        for (let i = d.events.length - 1; i >= 0; i--) {
          if (d.events[i] && d.events[i].warbond != null) { warbond = d.events[i].warbond; break; }
        }
      }
      out[d.id] = [msrp, warbond];
    }
  } catch (e) {}
  writeJSON(PRICES_FILE, out);
}

// ===================== MAIN =====================
(async () => {
  try {
    fs.mkdirSync(SHIPS_DIR, { recursive: true });
    rebuildPrices(); // garante o prices.json a partir dos arquivos atuais (mesmo sem snapshot novo)
    const sync = readJSON(SYNC_FILE, { lastSid: 0 });

    // 1) porta de entrada barata: há snapshot novo no scorg?
    const ccuHtml = await fetchGet(BASE_URL + CCU_PATH);
    const csrfM = ccuHtml.match(/<meta[^>]*name="csrf-token"[^>]*content="([^"]+)"/i);
    csrf = csrfM ? csrfM[1] : '';
    const latestSid = parseLatestSid(ccuHtml);
    if (!latestSid) { console.log('⚠️ could not read latest snapshot — aborting without error'); return; }

    if (latestSid === sync.lastSid) {
      console.log(`✓ nothing new (snapshot ${latestSid} already processed). Nothing to do.`);
      return;
    }
    console.log(`🔔 new snapshot: ${latestSid} (previous: ${sync.lastSid}). Scanning ships…`);

    // 2) varre as naves e regrava as que mudaram
    const ships = parseShipList(ccuHtml);
    let changed = 0, checked = 0, failed = 0;
    for (const [id, name] of ships) {
      try {
        const rec = parseShipInfo(await fetchShipInfo(id), id);
        if (!rec.name) rec.name = name;
        if (!rec.events.length && rec.current_value == null) { failed++; continue; }
        const file = path.join(SHIPS_DIR, id + '.json');
        const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        const next = JSON.stringify(rec);
        if (prev !== next) { fs.writeFileSync(file, next); changed++; console.log(`  • updated: ${rec.name} (#${id})`); }
        checked++;
      } catch (e) {
        failed++; console.log(`  ! failed on #${id}: ${String(e.message || e)}`);
      }
      await sleep(REQ_DELAY_MS);
    }

    rebuildIndex();
    rebuildPrices(); // regera o prices.json com os dados recém-varridos
    writeJSON(SYNC_FILE, { lastSid: latestSid, updatedAt: new Date().toISOString(), lastChanged: changed });
    console.log(`✅ done: ${checked} checked, ${changed} updated, ${failed} failed.`);
  } catch (e) {
    console.error('❌ general error (exiting without failing the job):', String(e.message || e));
    // exit 0 mesmo assim: o cron tenta de novo depois
  }
})();
