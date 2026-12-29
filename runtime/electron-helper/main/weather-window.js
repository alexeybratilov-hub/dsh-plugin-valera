'use strict';
/**
 * Компактное окно погоды для настольного питомца (Valera).
 * Привязано к окну Валеры и следует за ним при перетаскивании.
 * Компактный вид: «Сейчас» + «Завтра»; клик раскрывает/сворачивает неделю.
 * Окно не закрывается от клика вне себя или потери фокуса; компактный показ
 * скрывается через displaySeconds секунд (по умолчанию 10), раскрытая неделя — нет.
 * displaySeconds = 0 — не скрывать автоматически, только по крестику.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const COMPACT_WIDTH = 336;
const COMPACT_HEIGHT = 326;
const EXPANDED_WIDTH = 420;
const EXPANDED_HEIGHT = 700;
const AUTO_HIDE_MS = 10000;
const entriesByParent = new Map();
const entriesBySender = new Map();
let ipcRegistered = false;

const WMO_RU = {
  0: 'Ясно', 1: 'Преимущественно ясно', 2: 'Переменная облачность', 3: 'Пасмурно',
  45: 'Туман', 48: 'Туман с изморозью',
  51: 'Слабая морось', 53: 'Умеренная морось', 55: 'Сильная морось',
  56: 'Слабая ледяная морось', 57: 'Сильная ледяная морось',
  61: 'Небольшой дождь', 63: 'Умеренный дождь', 65: 'Сильный дождь',
  66: 'Небольшой ледяной дождь', 67: 'Сильный ледяной дождь',
  71: 'Небольшой снег', 73: 'Умеренный снег', 75: 'Сильный снег', 77: 'Снежная крупа',
  80: 'Небольшие ливни', 81: 'Умеренные ливни', 82: 'Сильные ливни',
  85: 'Небольшой снегопад', 86: 'Сильный снегопад',
  95: 'Гроза', 96: 'Гроза с мелким градом', 99: 'Гроза с крупным градом',
};
const WEEKDAYS_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS_SHORT_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_GENITIVE_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

let iconShapes = null;
function loadIconShapes() {
  if (iconShapes !== null) return iconShapes;
  try {
    const file = path.join(__dirname, '..', 'shared-core.js');
    const source = fs.readFileSync(file, 'utf8');
    const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder };
    vm.createContext(sandbox);
    vm.runInContext(source + ';globalThis.__envIconShapes = PetShared.envIconShapes;', sandbox);
    iconShapes = typeof sandbox.__envIconShapes === 'function' ? sandbox.__envIconShapes : () => [];
  } catch {
    iconShapes = () => [];
  }
  return iconShapes;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function temp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  const n = rounded === 0 ? 0 : rounded;
  return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n) + '°';
}
function numberText(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const fixed = value.toFixed(digits);
  const trimmed = digits > 0 ? fixed.replace(/\.?0+$/, '') : fixed;
  return trimmed.replace('.', ',').replace(/^-0$/, '0');
}
function precip(value) { return typeof value === 'number' && Number.isFinite(value) ? numberText(value, 1) + ' мм' : '—'; }
function probability(value) { return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) + '%' : ''; }
function humidity(value) { return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) + '%' : '—'; }
function wind(kmh) { return typeof kmh === 'number' && Number.isFinite(kmh) ? numberText(kmh / 3.6, 1) + ' м/с' : '—'; }
function summaryOf(code, fallback) {
  if (typeof WMO_RU[code] === 'string') return WMO_RU[code];
  return typeof fallback === 'string' && fallback.trim() !== '' ? fallback.trim() : 'Погода неизвестна';
}
function dateParts(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
  if (!m) return undefined;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(date.getTime())) return undefined;
  return { weekday: WEEKDAYS_RU[date.getDay()], day: date.getDate(), month: MONTHS_SHORT_RU[date.getMonth()], monthFull: MONTHS_GENITIVE_RU[date.getMonth()] };
}
function iconHtml(code, cls) {
  const shapes = loadIconShapes()(code) || [];
  const nodes = shapes.map((shape) => {
    if (!shape || typeof shape !== 'object') return '';
    if (shape.kind === 'path') return '<path d="' + esc(shape.d) + '"/>';
    if (shape.kind === 'line') return '<line x1="' + esc(shape.x1) + '" y1="' + esc(shape.y1) + '" x2="' + esc(shape.x2) + '" y2="' + esc(shape.y2) + '"/>';
    return '<circle cx="' + esc(shape.cx) + '" cy="' + esc(shape.cy) + '" r="' + esc(shape.r) + '"/>';
  }).join('');
  return '<span class="' + cls + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + nodes + '</svg></span>';
}

const CSS = [
  '*{box-sizing:border-box}',
  'html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:"Segoe UI",system-ui,-apple-system,"Noto Sans",Arial,sans-serif}',
  '.dsh-pet-weather{position:absolute;inset:0;overflow-y:auto;padding:12px 14px 10px;border-radius:18px;background:linear-gradient(155deg,rgba(255,255,255,.985),rgba(238,245,255,.975));color:#1b2430;font-size:13px;line-height:1.35;box-shadow:0 18px 48px rgba(15,23,42,.24),0 2px 8px rgba(15,23,42,.10);border:1px solid rgba(255,255,255,.9);cursor:pointer;user-select:none;white-space:normal;overflow-wrap:break-word;scrollbar-width:thin}',
  '.dsh-pet-weather:hover{border-color:rgba(42,111,176,.28)}',
  '.dsh-wx-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px}',
  '.dsh-wx-place{flex:1;min-width:0}',
  '.dsh-wx-close{flex:none;width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:50%;border:1px solid rgba(27,36,48,.12);background:rgba(255,255,255,.55);color:rgba(27,36,48,.62);font:inherit;font-size:15px;line-height:1;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}',
  '.dsh-wx-close:hover{color:#fff;background:rgba(214,64,82,.86);border-color:rgba(214,64,82,.4)}',
  '.dsh-wx-title{font-size:17px;font-weight:750;letter-spacing:-.01em;color:#14202e}',
  '.dsh-wx-date{font-size:12px;color:rgba(27,36,48,.55);margin-top:1px}',
  '.dsh-wx-src{flex:none;font-size:10.5px;font-weight:650;color:#2a6fb0;background:rgba(42,111,176,.10);border-radius:999px;padding:2px 8px;margin-top:2px}',
  '.dsh-wx-now{display:flex;align-items:center;gap:10px;margin:2px 0 8px}',
  '.dsh-wx-icon{display:inline-flex;flex:none;color:#4a78a8}',
  '.dsh-wx-icon svg{width:42px;height:42px;display:block}',
  '.dsh-wx-icon-sm{color:#5b86b3}',
  '.dsh-wx-icon-sm svg{width:26px;height:26px}',
  '.dsh-wx-temp{font-size:38px;line-height:1;font-weight:760;letter-spacing:-.03em;font-variant-numeric:tabular-nums;color:#111c29}',
  '.dsh-wx-cond{display:flex;flex-direction:column;gap:2px;min-width:0}',
  '.dsh-wx-summary{font-size:15px;font-weight:650;color:#263549}',
  '.dsh-wx-feels{font-size:12px;color:rgba(27,36,48,.62)}',
  '.dsh-wx-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:8px}',
  '.dsh-wx-metric{display:flex;flex-direction:column;gap:1px;padding:6px 8px;border-radius:10px;background:rgba(255,255,255,.68);border:1px solid rgba(27,36,48,.07)}',
  '.dsh-wx-metric-label{font-size:10.5px;color:rgba(27,36,48,.55);white-space:nowrap}',
  '.dsh-wx-metric-value{font-size:13px;font-weight:680;color:#182537;font-variant-numeric:tabular-nums;white-space:nowrap}',
  '.dsh-wx-today{padding:7px 10px;border-radius:12px;background:rgba(255,255,255,.72);border:1px solid rgba(27,36,48,.07);margin-bottom:0}',
  '.dsh-wx-today-row{display:flex;align-items:center;gap:8px}',
  '.dsh-wx-today-main{flex:1 1 auto;min-width:0}',
  '.dsh-wx-section-label{font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:rgba(27,36,48,.48)}',
  '.dsh-wx-today-summary{font-size:13px;font-weight:650;color:#1d2a3b}',
  '.dsh-wx-range{flex:none;font-size:13.5px;font-weight:700;font-variant-numeric:tabular-nums;color:#162334;white-space:nowrap}',
  '.dsh-wx-details{margin-top:4px;font-size:11.5px;line-height:1.35;color:rgba(27,36,48,.64)}',
  '.dsh-wx-week{display:flex;flex-direction:column;gap:0}',
  '.dsh-wx-week>.dsh-wx-section-label{margin-bottom:3px;margin-top:8px}',
  '.dsh-wx-day{padding:4px 0;border-top:1px solid rgba(27,36,48,.08)}',
  '.dsh-wx-day-top{display:flex;align-items:center;gap:7px}',
  '.dsh-wx-day-name{flex:none;width:64px;display:flex;flex-direction:column;line-height:1.2}',
  '.dsh-wx-weekday{font-size:12.5px;font-weight:700;color:#1d2a3b;text-transform:capitalize}',
  '.dsh-wx-daydate{font-size:10.5px;color:rgba(27,36,48,.52)}',
  '.dsh-wx-day-summary{flex:1 1 auto;min-width:0;font-size:12.5px;font-weight:600;color:#223043;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.dsh-wx-day-details{margin-top:3px;margin-left:71px}',
  '.dsh-wx-empty{padding:10px 0 6px;font-size:13px;color:rgba(27,36,48,.7)}',
  '.dsh-wx-foot{margin-top:8px;padding-top:6px;border-top:1px solid rgba(27,36,48,.08);font-size:10.5px;color:rgba(27,36,48,.45)}',
  '.dsh-wx-hint{margin-top:6px;font-size:10.5px;color:rgba(27,36,48,.45);text-align:center;line-height:1.25}',
  '.dsh-wx-expanded-only{display:none}',
  '.dsh-wx-week.dsh-wx-expanded-only{display:none}',
  '.dsh-wx-hint.dsh-wx-expanded-only{display:none}',
  'html.is-expanded .dsh-wx-compact-only{display:none}',
  'html.is-expanded .dsh-wx-week.dsh-wx-expanded-only{display:flex}',
  'html.is-expanded .dsh-wx-hint.dsh-wx-expanded-only{display:block}',
].join('\n');

function buildWeatherHtml(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const weather = raw.weather && typeof raw.weather === 'object' ? raw.weather : null;
  const title = typeof raw.city === 'string' && raw.city.trim() !== '' ? raw.city.trim() : weather && typeof weather.city === 'string' ? weather.city : 'Погода';
  const closeButton = '<button class="dsh-wx-close" type="button" aria-label="Закрыть окно погоды" title="Закрыть">✕</button>';
  const head = '<div class="dsh-wx-head"><div class="dsh-wx-place"><div class="dsh-wx-title">' + esc(title) + '</div>' + (weather ? '<div class="dsh-wx-date">' + esc(headerDate(weather)) + '</div>' : '') + '</div><div class="dsh-wx-src">Open-Meteo</div>' + closeButton + '</div>';
  const script = '<script>(function(){var card=document.querySelector(".dsh-pet-weather");if(!card)return;var close=card.querySelector(".dsh-wx-close");if(close){close.addEventListener("click",function(e){if(e&&e.stopPropagation)e.stopPropagation();if(window.petWeather&&typeof window.petWeather.close==="function")window.petWeather.close();});}card.addEventListener("click",function(e){if(e&&e.target&&e.target.closest&&e.target.closest(".dsh-wx-close"))return;if(e&&e.stopPropagation)e.stopPropagation();if(window.petWeather&&typeof window.petWeather.toggle==="function")window.petWeather.toggle();});})();<\/script>';
  if (!weather) {
    return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><style>' + CSS + '</style></head><body><div class="dsh-pet-weather">' + head + '<div class="dsh-wx-empty">Не удалось получить погоду. Попробуйте позже.</div></div>' + script + '</body></html>';
  }
  const daily = Array.isArray(weather.daily) ? weather.daily.filter((d) => d && typeof d === 'object') : [];
  const tomorrowRaw = daily[1];
  const week = daily.slice(1, 8);
  const observed = typeof weather.observedAt === 'string' && weather.observedAt.includes('T') ? weather.observedAt.split('T')[1].slice(0, 5) : '';
  const metrics = [
    '<div class="dsh-wx-metric"><span class="dsh-wx-metric-label">Влажность</span><span class="dsh-wx-metric-value">' + esc(humidity(weather.humidityPercent)) + '</span></div>',
    '<div class="dsh-wx-metric"><span class="dsh-wx-metric-label">Осадки</span><span class="dsh-wx-metric-value">' + esc(typeof weather.precipitationMm === 'number' ? precip(weather.precipitationMm) : '—') + '</span></div>',
    '<div class="dsh-wx-metric"><span class="dsh-wx-metric-label">Ветер</span><span class="dsh-wx-metric-value">' + esc(wind(weather.windKph)) + '</span></div>',
  ].join('');
  let body = head;
  body += '<div class="dsh-wx-now">' + iconHtml(weather.code, 'dsh-wx-icon') + '<div class="dsh-wx-temp">' + esc(temp(weather.temperatureC)) + '</div><div class="dsh-wx-cond"><div class="dsh-wx-summary">' + esc(summaryOf(weather.code, weather.summary)) + '</div><div class="dsh-wx-feels">Ощущается как ' + esc(temp(weather.apparentC)) + '</div></div></div>';
  body += '<div class="dsh-wx-metrics">' + metrics + '</div>';
  if (tomorrowRaw) {
    const details = [];
    if (typeof tomorrowRaw.apparentMinC === 'number' && typeof tomorrowRaw.apparentMaxC === 'number') details.push('Ощущается ' + temp(tomorrowRaw.apparentMinC) + '…' + temp(tomorrowRaw.apparentMaxC));
    const tp = [];
    if (typeof tomorrowRaw.precipMm === 'number') tp.push(precip(tomorrowRaw.precipMm));
    if (typeof tomorrowRaw.precipProb === 'number') tp.push('вероятность ' + probability(tomorrowRaw.precipProb));
    if (tp.length) details.push('Осадки: ' + tp.join(' · '));
    if (typeof tomorrowRaw.humidityPercent === 'number') details.push('Влажность: ' + humidity(tomorrowRaw.humidityPercent));
    body += '<div class="dsh-wx-today dsh-wx-compact-only"><div class="dsh-wx-today-row">' + iconHtml(tomorrowRaw.code, 'dsh-wx-icon dsh-wx-icon-sm') + '<div class="dsh-wx-today-main"><div class="dsh-wx-section-label">Завтра</div><div class="dsh-wx-today-summary">' + esc(summaryOf(tomorrowRaw.code, tomorrowRaw.summary)) + '</div></div><div class="dsh-wx-range">' + esc(temp(tomorrowRaw.tMinC) + '…' + temp(tomorrowRaw.tMaxC)) + '</div></div>' + (details.length ? '<div class="dsh-wx-details">' + esc(details.join(' · ')) + '</div>' : '') + '</div>';
  }
  if (week.length > 0) {
    body += '<div class="dsh-wx-week dsh-wx-expanded-only"><div class="dsh-wx-section-label">На неделю</div>';
    for (const day of week) {
      const parts = dateParts(day.date);
      const details = [];
      if (typeof day.apparentMinC === 'number' && typeof day.apparentMaxC === 'number') details.push('Ощущ. ' + temp(day.apparentMinC) + '…' + temp(day.apparentMaxC));
      const p = typeof day.precipMm === 'number' ? precip(day.precipMm) : '—';
      const pr = typeof day.precipProb === 'number' ? ' (' + probability(day.precipProb) + ')' : '';
      details.push('Осадки ' + p + pr);
      if (typeof day.humidityPercent === 'number') details.push('Влажн. ' + humidity(day.humidityPercent));
      body += '<div class="dsh-wx-day"><div class="dsh-wx-day-top"><div class="dsh-wx-day-name"><span class="dsh-wx-weekday">' + esc(parts ? parts.weekday : '') + '</span><span class="dsh-wx-daydate">' + esc(parts ? parts.day + ' ' + parts.month : day.date) + '</span></div>' + iconHtml(day.code, 'dsh-wx-icon dsh-wx-icon-sm') + '<div class="dsh-wx-day-summary">' + esc(summaryOf(day.code, day.summary)) + '</div><div class="dsh-wx-range">' + esc(temp(day.tMinC) + '…' + temp(day.tMaxC)) + '</div></div><div class="dsh-wx-details dsh-wx-day-details">' + esc(details.join(' · ')) + '</div></div>';
    }
    body += '</div>';
  }
  const footParts = [];
  if (observed) footParts.push('Наблюдение ' + observed);
  footParts.push('источник: Open-Meteo');
  body += '<div class="dsh-wx-foot">' + esc(footParts.join(' · ')) + '</div>';
  body += '<div class="dsh-wx-hint dsh-wx-compact-only">Нажмите, чтобы открыть прогноз на неделю</div>';
  body += '<div class="dsh-wx-hint dsh-wx-expanded-only">Нажмите, чтобы свернуть</div>';
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><style>' + CSS + '</style></head><body><div class="dsh-pet-weather">' + body + '</div>' + script + '</body></html>';
}
function headerDate(weather) {
  const daily = Array.isArray(weather.daily) ? weather.daily : [];
  const parts = daily[0] ? dateParts(daily[0].date) : undefined;
  if (parts) return parts.day + ' ' + parts.monthFull;
  const now = new Date();
  return now.getDate() + ' ' + MONTHS_GENITIVE_RU[now.getMonth()];
}

function clearAutoHide(entry) {
  if (entry && entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
}
function armAutoHide(entry) {
  if (!entry) return;
  clearAutoHide(entry);
  if (entry.expanded) return;
  if (!(entry.autoHideMs > 0)) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (!entry.expanded) closeEntry(entry);
  }, entry.autoHideMs);
}
function cleanupEntry(entry) {
  if (!entry) return;
  clearAutoHide(entry);
  if (entry.followTimer !== null) { clearInterval(entry.followTimer); entry.followTimer = null; }
  if (entry.parentWin && entry.onParentClosed) { try { entry.parentWin.removeListener('closed', entry.onParentClosed); } catch {} }
  if (entry.win && !entry.win.isDestroyed()) { try { entry.win.destroy(); } catch {} }
  if (entry.parentId !== undefined && entriesByParent.get(entry.parentId) === entry) entriesByParent.delete(entry.parentId);
  if (entry.senderId !== undefined && entriesBySender.get(entry.senderId) === entry) entriesBySender.delete(entry.senderId);
}
function closeEntry(entry) { cleanupEntry(entry); }

function computeBounds(entry) {
  const parentBounds = entry.parentWin.getBounds();
  let workArea;
  try { workArea = entry.screen.getDisplayMatching(parentBounds).workArea; } catch { workArea = entry.screen.getPrimaryDisplay().workArea; }
  const width = entry.expanded ? EXPANDED_WIDTH : COMPACT_WIDTH;
  const height = entry.expanded ? EXPANDED_HEIGHT : COMPACT_HEIGHT;
  const petLeft = parentBounds.x + entry.rel.x;
  const petRight = petLeft + entry.rel.w;
  const petTop = parentBounds.y + entry.rel.y;
  const gap = 14;
  let x = petLeft - gap - width;
  if (x < workArea.x + 6) {
    const rightX = petRight + gap;
    if (rightX + width <= workArea.x + workArea.width - 6) x = rightX;
    else x = Math.max(workArea.x + 6, Math.min(petLeft + entry.rel.w / 2 - width / 2, workArea.x + workArea.width - width - 6));
  }
  x = Math.max(workArea.x + 6, Math.min(x, workArea.x + workArea.width - width - 6));
  let y = petTop + 4;
  y = Math.max(workArea.y + 6, Math.min(y, workArea.y + workArea.height - height - 6));
  return { x: Math.round(x), y: Math.round(y), width, height };
}

function toggleEntry(entry) {
  if (!entry || !entry.win || entry.win.isDestroyed()) return;
  entry.expanded = !entry.expanded;
  if (entry.expanded) clearAutoHide(entry); else armAutoHide(entry);
  const bounds = computeBounds(entry);
  entry.win.setBounds(bounds);
  entry.win.webContents.executeJavaScript(entry.expanded ? 'document.documentElement.classList.add("is-expanded")' : 'document.documentElement.classList.remove("is-expanded")').catch(() => {});
}

function registerWeatherIpc(ipcMain) {
  if (ipcRegistered) return;
  ipcRegistered = true;
  ipcMain.on('pet:weather-toggle', (event) => {
    const entry = entriesBySender.get(event.sender.id);
    if (entry) toggleEntry(entry);
  });
  ipcMain.on('pet:weather-close', (event) => {
    const entry = entriesBySender.get(event.sender.id);
    if (entry) closeEntry(entry);
  });
}

function showWeatherWindow({ BrowserWindow, screen, parentWin, payload }) {
  if (!parentWin || parentWin.isDestroyed()) return;
  const parentId = parentWin.id;
  closeEntry(entriesByParent.get(parentId));
  const parentBounds = parentWin.getBounds();
  const anchor = payload && payload.anchor && typeof payload.anchor === 'object' ? payload.anchor : null;
  const ax = anchor ? Number(anchor.x) : NaN;
  const ay = anchor ? Number(anchor.y) : NaN;
  const aw = anchor ? Number(anchor.w) : NaN;
  const ah = anchor ? Number(anchor.h) : NaN;
  const rel = Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(aw) && Number.isFinite(ah) && aw > 0 && ah > 0
    ? { x: ax - parentBounds.x, y: ay - parentBounds.y, w: aw, h: ah }
    : { x: parentBounds.width * 0.25, y: parentBounds.height * 0.25, w: Math.min(parentBounds.width * 0.5, 250), h: Math.min(parentBounds.height * 0.5, 250) };
  const rawDisplaySeconds = payload && typeof payload.displaySeconds === 'number' && Number.isFinite(payload.displaySeconds) && payload.displaySeconds >= 0 ? payload.displaySeconds : NaN;
  const autoHideMs = Number.isFinite(rawDisplaySeconds) ? rawDisplaySeconds * 1000 : AUTO_HIDE_MS;
  const entry = { BrowserWindow, screen, parentWin, parentId, payload, expanded: false, win: null, followTimer: null, timer: null, autoHideMs, rel, onParentClosed: null, senderId: undefined };
  const bounds = computeBounds(entry);
  const preload = path.join(__dirname, '..', 'weather-preload.js');
  const win = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  entry.win = win;
  entry.senderId = win.webContents.id;
  try { win.setAlwaysOnTop(true, 'floating'); } catch {}
  try { win.setSkipTaskbar(true); } catch {}
  win.once('closed', () => cleanupEntry(entry));
  entry.onParentClosed = () => closeEntry(entry);
  parentWin.once('closed', entry.onParentClosed);
  entriesByParent.set(parentId, entry);
  entriesBySender.set(entry.senderId, entry);
  armAutoHide(entry);
  entry.followTimer = setInterval(() => {
    if (!entry.win || entry.win.isDestroyed() || !parentWin || parentWin.isDestroyed()) { cleanupEntry(entry); return; }
    const b = computeBounds(entry);
    const cur = entry.win.getBounds();
    if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) entry.win.setBounds(b);
  }, 50);
  const html = buildWeatherHtml(payload);
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => {
    if (win.isDestroyed()) return;
    win.showInactive();
  }).catch(() => {});
}

module.exports = { showWeatherWindow, buildWeatherHtml, registerWeatherIpc };
