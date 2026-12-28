import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CAPYBARA_DIR = path.join(here, '..', 'assets', 'capybara');
export const GIF_MIN_INTERVAL_MS = 180000;

export function loadReactionManifest(assetDir = CAPYBARA_DIR) {
  const m = JSON.parse(fs.readFileSync(path.join(assetDir, 'manifest.json'), 'utf8'));
  if (!m || m.version !== 1) throw new Error('Unsupported capybara manifest');
  return m;
}

export function validateReactionManifest(manifest, assetDir = CAPYBARA_DIR) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return { ok: false, errors: ['manifest is not an object'] };
  const stickers = Array.isArray(manifest.stickers) ? manifest.stickers : [];
  const gifs = Array.isArray(manifest.gifs) ? manifest.gifs : [];
  const avatars = Array.isArray(manifest.avatars) ? manifest.avatars : [];
  const stickerIds = new Set(); const gifIds = new Set(); const avatarIds = new Set();
  if (stickers.length !== 25) errors.push('expected 25 sticker slots, got ' + stickers.length);
  if (gifs.length !== 50) errors.push('expected 50 gifs, got ' + gifs.length);
  if (avatars.length !== 24) errors.push('expected 24 avatar visuals (all unique stickers), got ' + avatars.length);
  const checkFile = (rel, magic) => {
    const file = path.join(assetDir, String(rel || ''));
    if (!rel || !fs.existsSync(file)) { errors.push('missing file ' + rel); return; }
    const head = fs.readFileSync(file).subarray(0, magic.length);
    if (!head.equals(Buffer.from(magic))) errors.push('bad signature ' + rel);
  };
  for (const s of stickers) {
    if (!s.id || stickerIds.has(s.id)) errors.push('invalid/duplicate sticker id ' + s.id); stickerIds.add(s.id);
    checkFile(s.file, 'GIF89a');
    if (s.aliasOf && !stickers.some((x) => x.id === s.aliasOf)) errors.push('bad alias ' + s.aliasOf);
    if (!s.file || (s.aliasOf && s.file !== stickers.find((x) => x.id === s.aliasOf)?.file)) errors.push('alias file mismatch ' + s.id);
  }
  for (const g of gifs) {
    if (!g.id || gifIds.has(g.id)) errors.push('invalid/duplicate gif id ' + g.id); gifIds.add(g.id);
    checkFile(g.file, 'GIF89a');
    if (!g.sourceUrl) errors.push('missing sourceUrl ' + g.id);
  }
  for (const a of avatars) {
    if (!a.id || avatarIds.has(a.id)) errors.push('invalid/duplicate avatar id ' + a.id); avatarIds.add(a.id);
    checkFile(a.file, [137, 80, 78, 71, 13, 10, 26, 10]);
    if (!stickerIds.has(a.sticker)) errors.push('avatar sticker missing ' + a.sticker);
    if (a.sticker !== a.id) errors.push('avatar id must match its sticker ' + a.id);
    const st = stickers.find((s) => s.id === a.sticker);
    if (!st || st.aliasOf) errors.push('avatar must use a unique sticker ' + a.id);
    if (!a.name) errors.push('avatar name missing ' + a.id);
    if (a.idleGif !== (st ? st.file : `stickers/${a.sticker}.gif`)) errors.push('avatar idleGif mismatch ' + a.id);
    else checkFile(a.idleGif, 'GIF89a');
  }
  for (const s of stickers) if (!s.aliasOf && !avatarIds.has(s.id)) errors.push('missing avatar for sticker ' + s.id);
  const aliases = manifest.avatarAliases && typeof manifest.avatarAliases === 'object' ? manifest.avatarAliases : {};
  for (const [alias, id] of Object.entries(aliases)) {
    if (avatarIds.has(alias)) errors.push('avatar alias shadows a visual ' + alias);
    if (!avatarIds.has(id)) errors.push('avatar alias target missing ' + alias + ':' + id);
  }
  const bindingIds = new Set();
  const usedStickers = new Set();
  const bindings = Array.isArray(manifest.bindings) ? manifest.bindings : [];
  const hasPools = bindings.some((b) => Array.isArray(b.stickers));
  for (const b of bindings) {
    if (!b.id || bindingIds.has(b.id)) errors.push('invalid/duplicate binding ' + b.id); bindingIds.add(b.id);
    if (b.sticker && !stickerIds.has(b.sticker)) errors.push('binding sticker missing ' + b.id + ':' + b.sticker);
    if (b.stickers !== undefined) {
      if (!Array.isArray(b.stickers) || b.stickers.length === 0) errors.push('binding stickers invalid ' + b.id);
      else {
        const seen = new Set();
        for (const sid of b.stickers) {
          if (!stickerIds.has(sid)) errors.push('binding sticker missing ' + b.id + ':' + sid);
          if (seen.has(sid)) errors.push('duplicate binding sticker ' + b.id + ':' + sid);
          seen.add(sid);
          const st = stickers.find((s) => s.id === sid);
          if (st && st.aliasOf) errors.push('alias sticker in binding ' + b.id + ':' + sid);
          usedStickers.add(sid);
        }
        if (b.sticker !== undefined && b.sticker !== b.stickers[0]) errors.push('binding legacy sticker mismatch ' + b.id);
      }
    }
    for (const gid of b.gifs || []) if (!gifIds.has(gid)) errors.push('binding gif missing ' + b.id + ':' + gid);
    if (!Array.isArray(b.keywords)) errors.push('binding keywords missing ' + b.id);
  }
  if (hasPools) {
    const uniqueStickers = stickers.filter((s) => !s.aliasOf).map((s) => s.id);
    for (const sid of uniqueStickers) if (!usedStickers.has(sid)) errors.push('unused sticker ' + sid);
    const neutral = bindings.find((b) => b.id === 'neutral');
    if (!neutral || !Array.isArray(neutral.stickers)) errors.push('neutral stickers missing');
    else for (const sid of uniqueStickers) if (!neutral.stickers.includes(sid)) errors.push('neutral misses sticker ' + sid);
  }
  return { ok: errors.length === 0, errors };
}

export function createGifThrottle(options = {}) {
  const rawInterval = options.intervalMs;
  // Периодичность может быть числом (как раньше) или функцией: настройки базы гифок
  // читаются на каждой проверке, поэтому смена интервала/выключение действуют сразу.
  function resolveInterval() {
    let value;
    try { value = typeof rawInterval === 'function' ? rawInterval() : rawInterval; } catch { value = GIF_MIN_INTERVAL_MS; }
    if (value === Infinity) return Infinity;
    return Number.isFinite(value) && value >= 0 ? value : GIF_MIN_INTERVAL_MS;
  }
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const stateFile = typeof options.stateFile === 'string' ? options.stateFile : '';
  const persist = options.persist !== false;
  let lastGifAt = 0;
  let lastGifId = '';
  if (stateFile && persist) {
    try {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (Number.isFinite(saved?.lastGifAt) && saved.lastGifAt >= 0) lastGifAt = saved.lastGifAt;
      if (typeof saved?.lastGifId === 'string') lastGifId = saved.lastGifId;
    } catch {}
  }
  if (lastGifAt > nowFn() + 60000) { lastGifAt = 0; lastGifId = ''; }
  function save() {
    if (!stateFile || !persist) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const temp = stateFile + '.tmp';
      const cur = resolveInterval();
      fs.writeFileSync(temp, JSON.stringify({ version: 1, intervalMs: Number.isFinite(cur) ? cur : null, lastGifAt, lastGifId, updatedAt: new Date(nowFn()).toISOString() }, null, 2), 'utf8');
      fs.renameSync(temp, stateFile);
    } catch {}
  }
  return {
    get intervalMs() { return resolveInterval(); },
    canShowGif(at = nowFn()) { const cur = resolveInterval(); return Number.isFinite(cur) && at - lastGifAt >= cur; },
    remainingMs(at = nowFn()) { const cur = resolveInterval(); if (!Number.isFinite(cur)) return Infinity; return Math.max(0, cur - (at - lastGifAt)); },
    markGifShown(id = '', at = nowFn()) { lastGifAt = at; lastGifId = String(id || ''); save(); return lastGifAt; },
    state() { const at = nowFn(); const cur = resolveInterval(); return { intervalMs: cur, lastGifAt, lastGifId, remainingMs: Number.isFinite(cur) ? Math.max(0, cur - (at - lastGifAt)) : Infinity }; },
    stateFile,
  };
}

function norm(text) {
  return String(text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

/**
 * Picker by meaning. Explicit rules bind stickers/GIFs; 'alternate' switches kind on each
 * matching utterance so stickers and GIFs both participate. Recent ids are avoided.
 */
export function createReactionPicker(options = {}) {
  const manifest = options.manifest || loadReactionManifest(options.assetDir);
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const gifThrottle = options.gifThrottle || null;
  const getActivePack = typeof options.getActivePack === 'function' ? options.getActivePack : null;
  const getGifLibrary = typeof options.getGifLibrary === 'function' ? options.getGifLibrary : null;
  const routePrefix = typeof options.routePrefix === 'string' ? options.routePrefix.replace(/\/+$/, '') : '';
  const builtinBindings = Array.isArray(manifest.bindings) ? manifest.bindings : [];
  const builtinStickers = Array.isArray(manifest.stickers) ? manifest.stickers : [];
  const builtinGifs = Array.isArray(manifest.gifs) ? manifest.gifs : [];
  const builtinContext = {
    key: '@builtin', packId: '', custom: false,
    bindings: builtinBindings, stickers: builtinStickers, gifs: builtinGifs,
  };
  let lastScope = '';
  let lastKind = '';
  let lastId = '';
  let lastGifId = '';
  let recentIds = [];
  const stickerBags = new Map();

  /** Контекст активного пользовательского пакета: его стикеры и назначенные реакции. */
  function contextFor(active) {
    const pack = active && active.pack;
    if (!pack || pack.builtin || !Array.isArray(pack.skins) || pack.skins.length === 0) return builtinContext;
    const stickers = pack.skins.map((s) => ({
      id: s.id,
      name: typeof s.name === 'string' && s.name ? s.name : s.id,
      image: s.image,
      file: s.image,
      durationMs: Number(s.durationMs) > 0 ? Number(s.durationMs) : 3000,
    }));
    const reactions = pack.reactions && typeof pack.reactions === 'object' ? pack.reactions : {};
    const byId = new Map(stickers.map((s) => [s.id, s]));
    const bindings = [];
    for (const meta of builtinBindings) {
      let pool = Array.isArray(reactions[meta.id]) ? reactions[meta.id].map((id) => byId.get(id)).filter(Boolean) : [];
      if (pool.length === 0) pool = meta.id === 'neutral' ? stickers.slice() : stickers.slice(0, 3);
      const ids = [];
      for (const s of pool) if (!ids.includes(s.id)) ids.push(s.id);
      if (ids.length === 0) continue;
      bindings.push({
        // Режим и привязку GIF берём из манифеста; без базы гифок alternate сам
        // откатится на стикеры (gifs.length === 0), как раньше.
        id: meta.id, mode: typeof meta.mode === 'string' ? meta.mode : 'alternate', keywords: Array.isArray(meta.keywords) ? meta.keywords : [],
        stickers: ids, sticker: ids[0], gifs: Array.isArray(meta.gifs) ? meta.gifs.slice() : [],
      });
    }
    return { key: 'pack:' + pack.id, packId: pack.id, custom: true, bindings, stickers, gifs: [] };
  }
  function activeContext() {
    if (!getActivePack) return builtinContext;
    try { return contextFor(getActivePack()); } catch { return builtinContext; }
  }
  /** Снимок отдельной базы мемных гифок; null — режим совместимости без неё. */
  function activeGifLibrary() {
    if (!getGifLibrary) return null;
    try {
      const lib = getGifLibrary();
      if (!lib || !Array.isArray(lib.gifs)) return null;
      return {
        enabled: lib.enabled !== false,
        gifs: lib.gifs.filter((g) => g && typeof g.id === 'string' && g.id !== ''),
      };
    } catch { return null; }
  }
  /**
   * Кандидаты GIF для реакции: встроенные, привязанные к этой реакции в манифесте,
   * плюс все пользовательские гифки из базы (они универсальны). При выключенной
   * базе или без неё — прежний список привязки.
   */
  function gifCandidatesFor(binding, ctx, lib) {
    if (!lib) return (binding.gifs || []).map((id) => ctx.gifs.find((g) => g.id === id)).filter(Boolean);
    if (!lib.enabled) return [];
    const bound = [];
    for (const id of binding.gifs || []) {
      const hit = lib.gifs.find((g) => g.id === id && g.builtin !== false);
      if (hit && !bound.some((x) => x.id === hit.id)) bound.push(hit);
    }
    for (const g of lib.gifs) if (g.builtin === false && !bound.some((x) => x.id === g.id)) bound.push(g);
    return bound;
  }
  function stickerPoolOf(binding, ctx) {
    const list = Array.isArray(binding.stickers) && binding.stickers.length > 0 ? binding.stickers : binding.sticker ? [binding.sticker] : [];
    return list.map((id) => ctx.stickers.find((s) => s.id === id)).filter(Boolean);
  }
  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  function pickSticker(binding, pool, ctx) {
    const poolIds = pool.map((s) => s.id);
    const key = ctx.key + '|' + binding.id + '|' + poolIds.join(',');
    let bag = stickerBags.get(key);
    if (!Array.isArray(bag) || bag.length === 0) {
      bag = shuffleInPlace(poolIds.slice());
      stickerBags.set(key, bag);
    }
    // Координация: другие реакции стараются не забирать стикер, который остался
    // последним в чужом мешке, иначе следующей реакции пришлось бы либо повторить его
    // подряд, либо начать новый круг досрочно.
    const reserved = new Set();
    for (const other of ctx.bindings) {
      if (other === binding || other.id === binding.id) continue;
      const otherIds = stickerPoolOf(other, ctx).map((s) => s.id);
      if (!otherIds.length) continue;
      const otherKey = ctx.key + '|' + other.id + '|' + otherIds.join(',');
      let otherBag = stickerBags.get(otherKey);
      if (!Array.isArray(otherBag)) { otherBag = shuffleInPlace(otherIds.slice()); stickerBags.set(otherKey, otherBag); }
      if (otherBag.length === 1) reserved.add(otherBag[0]);
    }
    let idx = -1;
    for (let i = bag.length - 1; i >= 0; i -= 1) {
      if (bag[i] !== lastId && !reserved.has(bag[i])) { idx = i; break; }
    }
    if (idx < 0) for (let i = bag.length - 1; i >= 0; i -= 1) {
      if (bag[i] !== lastId) { idx = i; break; }
    }
    if (idx < 0 && poolIds.length > 1) {
      // Компромисс: если все оставшиеся кандидаты — только что показанный стикер,
      // приоритет у запрета немедленного повтора; круг начинается досрочно.
      bag = shuffleInPlace(poolIds.slice());
      stickerBags.set(key, bag);
      for (let i = bag.length - 1; i >= 0; i -= 1) {
        if (bag[i] !== lastId) { idx = i; break; }
      }
    }
    if (idx < 0) idx = bag.length - 1;
    const id = bag.splice(idx, 1)[0];
    return pool.find((s) => s.id === id);
  }
  function findBinding(text, context, ctx) {
    const bindings = ctx.bindings;
    const t = norm(text);
    const fallbackId = context === 'error' ? 'error_stress' : context === 'success' ? 'approval' : 'neutral';
    if (!t) return bindings.find((b) => b.id === fallbackId) || bindings.find((b) => b.id === 'neutral');
    let best = null; let bestScore = 0;
    for (const b of bindings) {
      if (b.id === 'neutral') continue;
      let score = 0;
      for (const kw of b.keywords || []) {
        const k = norm(kw);
        if (k && t.includes(k)) score += Math.max(1, Math.min(5, Math.ceil(k.length / 4)));
      }
      if (score > bestScore) { bestScore = score; best = b; }
    }
    if (best) return best;
    return bindings.find((b) => b.id === fallbackId) || bindings.find((b) => b.id === 'neutral');
  }

  function choose(text, opts = {}) {
    const ctx = activeContext();
    const lib = activeGifLibrary();
    if (ctx.key !== lastScope) {
      lastScope = ctx.key;
      lastKind = '';
      lastId = '';
      lastGifId = '';
      recentIds = [];
    }
    const binding = opts.bindingId
      ? ctx.bindings.find((b) => b.id === opts.bindingId) || findBinding(text, opts.context, ctx)
      : findBinding(text, opts.context, ctx);
    if (!binding) throw new Error('No reaction bindings for pack ' + ctx.key);
    const stickerPool = stickerPoolOf(binding, ctx);
    let sticker = stickerPool[0] || null;
    const gifs = gifCandidatesFor(binding, ctx, lib);
    let kind = '';
    if (binding.mode === 'sticker' && sticker) kind = 'sticker';
    else if (binding.mode === 'gif' && gifs.length) kind = 'gif';
    else if (binding.mode === 'alternate') {
      if (lastKind === 'sticker' && gifs.length) kind = 'gif';
      else if (lastKind === 'gif' && sticker) kind = 'sticker';
      else if (sticker) kind = 'sticker';
      else if (gifs.length) kind = 'gif';
      else if (sticker) kind = 'sticker';
    }
    if (!kind) kind = sticker ? 'sticker' : 'gif';
    if (kind === 'gif' && gifThrottle && !gifThrottle.canShowGif()) {
      if (sticker) kind = 'sticker';
      else {
        const fallbackSticker = ctx.stickers.find(Boolean) || null;
        if (fallbackSticker) { sticker = fallbackSticker; kind = 'sticker'; }
      }
    }
    let item;
    if (kind === 'gif') {
      let available = gifs.filter((g) => !recentIds.includes(g.id) && g.id !== lastGifId);
      if (!available.length) available = gifs.filter((g) => g.id !== lastGifId && g.id !== lastId);
      if (!available.length) available = gifs.filter((g) => g.id !== lastGifId);
      if (!available.length) available = gifs;
      if (!available.length) throw new Error('No gif candidates for binding ' + binding.id);
      item = available[Math.min(available.length - 1, Math.floor(random() * available.length))];
    } else {
      if (stickerPool.length) item = pickSticker(binding, stickerPool, ctx);
      else if (sticker) item = sticker;
      else throw new Error('No sticker candidate for binding ' + binding.id);
    }
    if (kind === 'gif') { lastGifId = item.id; if (gifThrottle) gifThrottle.markGifShown(item.id); }
    lastKind = kind; lastId = item.id;
    recentIds.push(item.id); if (recentIds.length > 8) recentIds = recentIds.slice(-8);
    if (ctx.custom && kind === 'sticker') {
      return {
        bindingId: binding.id,
        kind: 'sticker',
        id: item.id,
        file: item.image,
        packId: ctx.packId,
        url: routePrefix + '/skin-image?pack=' + encodeURIComponent(ctx.packId) + '&skin=' + encodeURIComponent(item.id),
        description: item.name || '',
        tags: [],
        durationMs: item.durationMs || 0,
      };
    }
    if (kind === 'gif' && item.builtin === false) {
      return {
        bindingId: binding.id,
        kind: 'gif',
        id: item.id,
        gifId: item.id,
        url: routePrefix + '/meme-gif?id=' + encodeURIComponent(item.id),
        description: item.description || '',
        tags: item.tags || [],
        durationMs: item.durationMs || 3000,
      };
    }
    return {
      bindingId: binding.id,
      kind,
      id: item.id,
      file: item.file,
      url: routePrefix + '/capybara/' + item.file,
      description: item.description || '',
      tags: item.tags || [],
      durationMs: item.durationMs || 0,
    };
  }
  return {
    choose,
    pick: choose,
    reset() { lastKind = ''; lastId = ''; lastGifId = ''; recentIds = []; stickerBags.clear(); },
    state() { return { lastKind, lastId, recentIds: [...recentIds], bindings: builtinBindings.length, gifThrottle: gifThrottle ? gifThrottle.state() : null }; },
  };
}

export function reactionCandidatesSummary(manifest) {
  return {
    stickers: manifest.stickers.length,
    gifs: manifest.gifs.length,
    avatars: manifest.avatars.length,
    bindings: manifest.bindings.length,
  };
}
