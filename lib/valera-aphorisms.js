import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APHORISMS_FILE = path.join(here, '..', 'assets', 'aphorisms.json');

export function loadAphorisms(file = APHORISMS_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const v = validateAphorisms(raw);
  if (!v.ok) throw new Error('Invalid aphorism base: ' + v.errors.slice(0, 3).join('; '));
  return raw.items.map((it) => ({ id: it.id, theme: it.theme, text: String(it.text).trim() }));
}

export function validateAphorisms(raw, { expected } = {}) {
  const errors = [];
  const isObject = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  const items = Array.isArray(raw) ? raw : isObject && Array.isArray(raw.items) ? raw.items : [];
  if (!Array.isArray(items)) errors.push('items is not an array');
  const declared = isObject && Number.isFinite(raw.count) ? raw.count : undefined;
  if (expected === undefined) {
    if (!isObject) errors.push('raw must be an object with count');
    else if (declared === undefined || declared <= 0) errors.push('count must be a positive number');
  } else if (!Number.isFinite(expected) || expected <= 0) errors.push('expected must be a positive number');
  const want = expected !== undefined ? expected : declared !== undefined ? declared : items.length;
  if (items.length !== want) errors.push('expected ' + want + ' items, got ' + items.length);
  const ids = new Set(); const texts = new Set();
  for (const it of items) {
    if (!it || typeof it !== 'object') { errors.push('non-object item'); continue; }
    if (it.id === undefined || ids.has(it.id)) errors.push('duplicate/invalid id ' + it.id);
    ids.add(it.id);
    if (typeof it.theme !== 'string' || !it.theme.trim()) errors.push('empty theme ' + it.id);
    if (typeof it.text !== 'string' || !it.text.trim()) { errors.push('empty text ' + it.id); continue; }
    const key = it.text.trim().toLowerCase().replace(/\s+/g, ' ');
    if (texts.has(key)) errors.push('duplicate text ' + it.id);
    texts.add(key);
  }
  if (raw && !Array.isArray(raw) && raw.count !== undefined && raw.count !== items.length) errors.push('count mismatch ' + raw.count + ' != ' + items.length);
  return { ok: errors.length === 0, count: items.length, uniqueIds: ids.size, uniqueTexts: texts.size, errors };
}

function shuffleInPlace(arr, random) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Shuffle-bag of aphorisms with persistent cycle state and a 50/50 hybrid turn counter.
 * State is stored under user state dir or an explicit stateFile.
 */
export function createAphorismDeck(options = {}) {
  const file = options.file || APHORISMS_FILE;
  const items = options.items ? options.items.map((it) => ({ id: it.id, theme: it.theme, text: it.text })) : loadAphorisms(file);
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const byId = new Map(items.map((it) => [it.id, it]));
  const stateFile = options.stateFile || null;
  let cycle = 0; let order = []; let nextIndex = 0; let lastId = ''; let hybridCount = 0; let storageError = '';

  function normalizeOrder(candidate) {
    if (!Array.isArray(candidate) || candidate.length !== items.length) return null;
    const seen = new Set(); const out = [];
    for (const id of candidate) { if (!byId.has(id) || seen.has(id)) return null; seen.add(id); out.push(id); }
    return out.length === items.length ? out : null;
  }
  function loadState() {
    if (!stateFile) return;
    try {
      if (!fs.existsSync(stateFile)) return;
      const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!s || s.version !== 1) return;
      const ord = normalizeOrder(s.order);
      if (!ord) return;
      order = ord;
      cycle = Number.isFinite(s.cycle) && s.cycle >= 1 ? s.cycle : 1;
      nextIndex = Number.isFinite(s.next) ? Math.min(ord.length, Math.max(0, s.next)) : 0;
      lastId = typeof s.lastId === 'string' && byId.has(s.lastId) ? s.lastId : '';
      hybridCount = Number.isFinite(s.hybridCount) && s.hybridCount >= 0 ? Math.floor(s.hybridCount) : 0;
    } catch { /* corrupted state -> fresh deck below */ }
  }
  function persist() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const temp = stateFile + '.' + process.pid + '.' + Math.random().toString(16).slice(2) + '.tmp';
      fs.writeFileSync(temp, JSON.stringify({ version: 1, cycle, order, next: nextIndex, lastId, hybridCount }), 'utf8');
      fs.renameSync(temp, stateFile);
      storageError = '';
    } catch (error) { storageError = error instanceof Error ? error.message : String(error); }
  }
  function newCycle(advance) {
    const ids = items.map((it) => it.id);
    shuffleInPlace(ids, random);
    const previousLast = lastId;
    if (advance) cycle = cycle > 0 ? cycle + 1 : 1; else cycle = 1;
    if (previousLast && ids.length > 1 && ids[0] === previousLast) {
      const j = 1 + Math.floor(random() * (ids.length - 1));
      [ids[0], ids[j]] = [ids[j], ids[0]];
    }
    order = ids; nextIndex = 0;
  }
  loadState();
  if (!order.length) newCycle(false);

  function next() {
    if (nextIndex >= order.length) newCycle(true);
    const id = order[nextIndex]; nextIndex += 1; lastId = id;
    persist();
    const it = byId.get(id);
    return { id: it.id, theme: it.theme, text: it.text, cycle, position: nextIndex, remaining: order.length - nextIndex };
  }
  function nextMode() {
    const mode = hybridCount % 2 === 0 ? 'aphorism' : 'live';
    hybridCount += 1;
    persist();
    return mode;
  }
  function summary() {
    return { total: items.length, cycle, position: nextIndex, remaining: order.length - nextIndex, lastId, hybridCount, storageError };
  }
  return { next, nextMode, summary };
}
