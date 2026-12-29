// Универсальная система окон Валеры: погода как первый модуль, drag/close/focus и расширяемость.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const hasPlaywright = fs.existsSync(path.join(repo, 'node_modules', 'playwright', 'package.json'));
const hasEdge = fs.existsSync(edge);

const sampleWeather = (city = 'Красноярск', temp = -8) => ({
  city,
  weather: {
    code: 71,
    summary: 'Небольшой снег',
    temperatureC: temp,
    apparentC: temp - 5,
    humidityPercent: 78,
    precipitationMm: 1.2,
    windKph: 14,
    observedAt: '2026-12-29T10:40',
    daily: [
      { date: '2026-12-29', code: 71, summary: 'Небольшой снег', tMinC: -12, tMaxC: -6, apparentMinC: -18, apparentMaxC: -11, precipMm: 1.2, precipProb: 72, humidityPercent: 78 },
      { date: '2026-12-30', code: 3, summary: 'Пасмурно', tMinC: -15, tMaxC: -9, apparentMinC: -21, apparentMaxC: -14, precipMm: 0.4, precipProb: 34, humidityPercent: 74 },
      { date: '2026-12-31', code: 1, summary: 'Преимущественно ясно', tMinC: -19, tMaxC: -11, apparentMinC: -25, apparentMaxC: -16, precipMm: 0.1, precipProb: 12, humidityPercent: 69 },
      { date: '2027-01-01', code: 73, summary: 'Умеренный снег', tMinC: -14, tMaxC: -8, apparentMinC: -20, apparentMaxC: -13, precipMm: 2.6, precipProb: 81, humidityPercent: 82 },
      { date: '2027-01-02', code: 0, summary: 'Ясно', tMinC: -23, tMaxC: -16, apparentMinC: -29, apparentMaxC: -21, precipMm: 0.0, precipProb: 5, humidityPercent: 65 },
      { date: '2027-01-03', code: 45, summary: 'Туман', tMinC: -21, tMaxC: -14, apparentMinC: -26, apparentMaxC: -18, precipMm: 0.2, precipProb: 18, humidityPercent: 86 },
      { date: '2027-01-04', code: 61, summary: 'Небольшой дождь', tMinC: -9, tMaxC: -3, apparentMinC: -14, apparentMaxC: -8, precipMm: 1.8, precipProb: 64, humidityPercent: 80 },
      { date: '2027-01-05', code: 2, summary: 'Переменная облачность', tMinC: -12, tMaxC: -5, apparentMinC: -17, apparentMaxC: -10, precipMm: 0.3, precipProb: 22, humidityPercent: 71 }
    ]
  },
  petId: 'main',
  ts: Date.now()
});

test('Валера: модульные окна и интерактивная погода у аватара', { skip: !(hasEdge && hasPlaywright) }, async () => {
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  const envStart = client.indexOf('//#region src/shared/env-view.ts');
  const windowsStart = client.indexOf('//#region src/client/valera/windows.ts');
  const bubbleStart = client.indexOf('//#region src/client/bubble.ts');
  assert.ok(envStart >= 0 && windowsStart > envStart && bubbleStart > windowsStart, 'регионы окна и погоды должны существовать');
  assert.equal(client.includes('function makeWeatherWindow'), false, 'старое окно погоды удалено');
  assert.equal(client.includes('dsh-pet-weather'), false, 'старые стили погоды удалены');
  const envViewSrc = client.slice(envStart, windowsStart);
  const windowsSrc = client.slice(windowsStart, bubbleStart);
  assert.match(windowsSrc, /function createValeraWindows\(\)/);
  assert.match(windowsSrc, /window\.__valeraWindows = ValeraWindows/);
  assert.match(client, /windows\.open\("weather", \{ loading: true, petId \}\)/);
  assert.match(client, /windows\.open\("weather", \{ env: hit, loading: false, petId: hit\.petId \}\)/);
  assert.match(windowsSrc, /const AUTO_HIDE_MS = 10000/);
  assert.match(windowsSrc, /env\.manager\.close\("weather"\)/);
  assert.match(windowsSrc, /displaySeconds/);

  const pwPkg = JSON.parse(fs.readFileSync(path.join(repo, 'node_modules', 'playwright', 'package.json'), 'utf8'));
  const pwEntry = path.resolve(path.join(repo, 'node_modules', 'playwright'), pwPkg.main);
  const { chromium } = await import(pathToFileURL(pwEntry).href);
  const browser = await chromium.launch({ executablePath: edge, headless: true });
  const artifacts = path.join(os.tmpdir(), 'valera-windows-test');
  fs.mkdirSync(artifacts, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const darkCss = ':root{--dsw-alias-bg-layer-1:#14161a;--dsw-alias-label-primary:#f1f3f5;--dsw-alias-label-secondary:#a9b0bb;--dsw-font-family:"Segoe UI",system-ui,sans-serif}*{box-sizing:border-box}html,body{margin:0;height:100%;background:radial-gradient(circle at 75% 18%,#22314b 0,#11141a 42%,#0b0d12 100%);color:#f1f3f5;font-family:"Segoe UI",system-ui,sans-serif;overflow:hidden}';
    await page.setContent('<!doctype html><html lang="ru"><head><style>' + darkCss + '</style></head><body><div class="bg-glow"></div><div class="dsh-pet-root" style="position:fixed;left:1050px;top:150px;width:250px;height:170px;pointer-events:none"><div class="dsh-pet-hit" data-pet-id="main" style="position:absolute;left:55px;top:20px;width:150px;height:140px;border-radius:32px;background:linear-gradient(145deg,#d6a66b,#8b5e35);box-shadow:0 18px 40px rgba(0,0,0,.35)"></div></div></body></html>');
    await page.addScriptTag({ content: 'function envIconShapes(){return [{kind:"circle",cx:12,cy:12,r:8},{kind:"line",x1:5,y1:12,x2:19,y2:12}];}\n' + envViewSrc + '\n' + windowsSrc });

    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), sampleWeather());
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    const initial = await page.evaluate(() => {
      const win = document.querySelector('.vwm-window[data-valera-window="weather"]');
      const hit = document.querySelector('.dsh-pet-hit').getBoundingClientRect();
      const r = win.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, hit: { left: hit.left, top: hit.top, right: hit.right, bottom: hit.bottom }, close: !!win.querySelector('.vwm-close'), toggle: win.querySelector('.vwm-wx-toggle')?.textContent, temp: win.querySelector('.vwm-wx-temp')?.textContent, expanded: win.classList.contains('is-expanded') };
    });
    assert.ok(initial.close, 'у окна есть крестик');
    assert.equal(initial.expanded, false);
    assert.equal(initial.temp, '−8°');
    assert.match(initial.toggle, /Подробный прогноз/);
    assert.ok(initial.x + initial.w <= initial.hit.left, 'окно стоит слева от аватара и не перекрывает его');
    assert.ok(initial.x >= 12 && initial.y >= 12);
    await page.screenshot({ path: path.join(artifacts, 'dark-compact.png') });

    // Перетаскивание аватара: окно остаётся открытым, следует за ним и не теряет интерактивность.
    const beforeDrag = await page.evaluate(() => { const r = document.querySelector('.vwm-window').getBoundingClientRect(); return { x: r.left, y: r.top }; });
    await page.evaluate(() => { const root = document.querySelector('.dsh-pet-root'); root.style.left = '850px'; root.style.top = '250px'; });
    await page.waitForTimeout(80);
    const afterDrag = await page.evaluate(() => { const win = document.querySelector('.vwm-window'); const r = win.getBoundingClientRect(); return { x: r.left, y: r.top, open: win.isConnected, ready: win.classList.contains('is-ready') }; });
    assert.equal(afterDrag.open, true);
    assert.equal(afterDrag.ready, true);
    assert.ok(Math.abs((afterDrag.x - beforeDrag.x) + 200) <= 1, 'окно сдвинулось вслед за аватаром по X: ' + JSON.stringify({ beforeDrag, afterDrag }));
    assert.ok(Math.abs((afterDrag.y - beforeDrag.y) - 100) <= 1, 'окно сдвинулось вслед за аватаром по Y: ' + JSON.stringify({ beforeDrag, afterDrag }));

    // Клик по подсказке раскрывает неделю и не закрывает окно.
    await page.locator('.vwm-wx-toggle').click();
    await page.waitForFunction(() => document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    const expanded = await page.evaluate(() => {
      const win = document.querySelector('.vwm-window');
      return { open: win.isConnected, expanded: win.classList.contains('is-expanded'), cards: win.querySelectorAll('.vwm-wx-day').length, width: win.getBoundingClientRect().width, label: win.querySelector('.vwm-wx-toggle')?.textContent, buttons: win.querySelectorAll('button').length };
    });
    assert.equal(expanded.open, true);
    assert.equal(expanded.expanded, true);
    assert.equal(expanded.cards, 7);
    assert.ok(expanded.width > 420, 'раскрытое окно шире: ' + JSON.stringify(expanded));
    assert.match(expanded.label, /Свернуть прогноз/);
    assert.ok(expanded.buttons >= 2);
    await page.screenshot({ path: path.join(artifacts, 'dark-expanded.png') });

    // Клик по самой карточке тоже переключает детали, но не закрывает окно.
    await page.locator('.vwm-wx-hero').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('weather')), true);
    // Клик вне окна больше не закрывает его.
    await page.mouse.click(40, 720);
    await page.waitForTimeout(40);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('weather')), true);

    // Обновление данных сохраняет открытое окно и раскрытое состояние.
    await page.locator('.vwm-wx-toggle').click();
    await page.waitForFunction(() => document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), sampleWeather('Ачинск', -11));
    await page.waitForFunction(() => document.querySelector('.vwm-wx-temp')?.textContent === '−11°');
    const updated = await page.evaluate(() => { const win = document.querySelector('.vwm-window'); return { open: win.isConnected, expanded: win.classList.contains('is-expanded'), title: win.querySelector('.vwm-title')?.textContent, days: win.querySelectorAll('.vwm-wx-day').length }; });
    assert.deepEqual(updated, { open: true, expanded: true, title: 'Ачинск', days: 7 });

    // Крестик закрывает окно, даже если оно раскрыто.
    await page.locator('.vwm-close').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window'));
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('weather')), false);

    // Повторное открытие через меню: окно сразу показывает прошлые данные и не закрывается от клика.
    await page.evaluate(() => window.ValeraWindows.open('weather', { loading: true, petId: 'main' }));
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    assert.equal(await page.evaluate(() => document.querySelector('.vwm-wx-temp')?.textContent), '−11°');
    await page.locator('.vwm-wx-hero').click();
    await page.waitForFunction(() => document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    await page.locator('.vwm-close').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window'));

    // Произвольный модуль подключается через реестр, перетаскивается за заголовок и закрывается.
    await page.evaluate(() => {
      window.ValeraWindows.register({ id: 'demo', title: 'Демо-модуль', kicker: 'Модуль', width: 260, drag: true, persistGeom: false, mount(env) { const box = document.createElement('div'); box.textContent = 'Новая функция подключена'; box.style.padding = '12px 16px 16px'; env.body.appendChild(box); return { update() {} }; } });
      window.ValeraWindows.open('demo', {});
    });
    await page.waitForSelector('.vwm-window[data-valera-window="demo"].is-ready');
    const demoBefore = await page.evaluate(() => { const r = document.querySelector('.vwm-window[data-valera-window="demo"]').getBoundingClientRect(); return { x: r.left, y: r.top, list: window.ValeraWindows.list().map((d) => d.id) }; });
    assert.ok(demoBefore.list.includes('demo') && demoBefore.list.includes('weather'));
    const header = await page.locator('.vwm-window[data-valera-window="demo"] .vwm-header').boundingBox();
    await page.mouse.move(header.x + 60, header.y + 20);
    await page.mouse.down();
    await page.mouse.move(header.x - 80, header.y + 90, { steps: 5 });
    await page.mouse.up();
    const demoAfter = await page.evaluate(() => { const r = document.querySelector('.vwm-window[data-valera-window="demo"]').getBoundingClientRect(); return { x: r.left, y: r.top }; });
    assert.ok(demoAfter.x < demoBefore.x - 100, 'окно модуля перетаскивается по X');
    assert.ok(demoAfter.y > demoBefore.y + 50, 'окно модуля перетаскивается по Y');
    await page.mouse.click(30, 700);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('demo')), true);
    await page.locator('.vwm-window[data-valera-window="demo"] .vwm-close').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window[data-valera-window="demo"]'));

    // Светлая тема: читаемость и отсутствие поломки вёрстки.
    await page.evaluate(() => { document.documentElement.style.setProperty('--dsw-alias-bg-layer-1', '#f4f7fc'); document.documentElement.style.setProperty('--dsw-alias-label-primary', '#162033'); document.documentElement.style.background = 'radial-gradient(circle at 75% 18%,#dbe9ff 0,#eef3fa 46%,#e8eef7 100%)'; document.body.style.background = 'transparent'; });
    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), sampleWeather());
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    await page.screenshot({ path: path.join(artifacts, 'light-compact.png') });
    await page.locator('.vwm-wx-toggle').click();
    await page.waitForFunction(() => document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    await page.screenshot({ path: path.join(artifacts, 'light-expanded.png') });

    // Узкий экран: окно остаётся в пределах вьюпорта, без горизонтальной прокрутки.
    await page.setViewportSize({ width: 360, height: 640 });
    await page.evaluate(() => { const root = document.querySelector('.dsh-pet-root'); root.style.left = '175px'; root.style.top = '72px'; });
    await page.waitForTimeout(100);
    const narrow = await page.evaluate(() => {
      const r = document.querySelector('.vwm-window').getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, vw: window.innerWidth, vh: window.innerHeight, overflowX: document.documentElement.scrollWidth - window.innerWidth, bodyOverflowX: document.body.scrollWidth - document.body.clientWidth };
    });
    assert.ok(narrow.width <= 336 + 1, 'окно не шире узкого экрана: ' + JSON.stringify(narrow));
    assert.ok(narrow.left >= 11 && narrow.right <= narrow.vw - 11, 'окно вписано по X: ' + JSON.stringify(narrow));
    assert.ok(narrow.top >= 11 && narrow.bottom <= narrow.vh - 11, 'окно вписано по Y: ' + JSON.stringify(narrow));
    assert.ok(narrow.overflowX <= 1 && narrow.bodyOverflowX <= 1, 'нет горизонтальной прокрутки: ' + JSON.stringify(narrow));
    await page.screenshot({ path: path.join(artifacts, 'mobile-expanded.png') });

    // Автоскрытие компактной погоды через 10 секунд; раскрытая неделя таймер отменяет.
    await page.evaluate(() => {
      window.__realSetTimeout = window.setTimeout;
      window.__valeraHideDelays = [];
      window.setTimeout = function (fn, ms, ...args) {
        if (ms === 10000) {
          window.__valeraHideDelays.push(ms);
          return window.__realSetTimeout(fn, 1200, ...args);
        }
        return window.__realSetTimeout(fn, ms, ...args);
      };
    });
    await page.evaluate(() => { window.ValeraWindows.close('weather'); });
    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), sampleWeather());
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    await page.waitForFunction(() => !window.ValeraWindows.isOpen('weather'), { timeout: 3000 });
    const hideInfo = await page.evaluate(() => ({ delays: window.__valeraHideDelays, open: window.ValeraWindows.isOpen('weather') }));
    assert.equal(hideInfo.delays[0], 10000, 'компактная погода скрывается через 10 секунд');
    assert.equal(hideInfo.open, false);

    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), sampleWeather());
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    await page.locator('.vwm-wx-toggle').click();
    await page.waitForFunction(() => document.querySelector('.vwm-window')?.classList.contains('is-expanded'));
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('weather')), true, 'раскрытая неделя не скрывается по таймеру');
    await page.locator('.vwm-wx-toggle').click();
    await page.waitForFunction(() => !window.ValeraWindows.isOpen('weather'), { timeout: 2000 });

    // Настраиваемая длительность показа и режим 0 (закрытие только вручную).
    await page.evaluate(() => {
      window.__valeraHideDelays = [];
      window.setTimeout = function (fn, ms, ...args) {
        if (ms >= 1000 && ms <= 60000) {
          window.__valeraHideDelays.push(ms);
          return window.__realSetTimeout(fn, 180, ...args);
        }
        return window.__realSetTimeout(fn, ms, ...args);
      };
    });
    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), { ...sampleWeather(), displaySeconds: 7 });
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    await page.waitForFunction(() => !window.ValeraWindows.isOpen('weather'), { timeout: 2000 });
    assert.equal(await page.evaluate(() => window.__valeraHideDelays[0]), 7000, 'окно погоды скрывается через заданные 7 секунд');
    await page.evaluate((env) => window.ValeraWindows.open('weather', { env, loading: false, petId: 'main' }), { ...sampleWeather(), displaySeconds: 0 });
    await page.waitForSelector('.vwm-window[data-valera-window="weather"].is-ready');
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('weather')), true, 'при длительности 0 окно не скрывается автоматически');
    await page.locator('.vwm-close').click();
    await page.waitForFunction(() => !window.ValeraWindows.isOpen('weather'));
    await page.evaluate(() => { window.setTimeout = window.__realSetTimeout; delete window.__realSetTimeout; });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Валера: настольное окно погоды скрывается через 10 секунд и закрывается крестиком', () => {
  const require = createRequire(import.meta.url);
  const weatherWindow = require('../runtime/electron-helper/main/weather-window.js');
  const html = weatherWindow.buildWeatherHtml({
    city: 'Красноярск',
    weather: { code: 3, summary: 'Пасмурно', temperatureC: -8, apparentC: -13, humidityPercent: 78, windKph: 10, observedAt: '2026-12-29T10:00', daily: [] }
  });
  assert.match(html, /class="dsh-wx-close"/);
  assert.match(html, /petWeather\.close\(\)/);
  assert.match(html, /petWeather\.toggle\(\)/);
  const emptyHtml = weatherWindow.buildWeatherHtml({});
  assert.match(emptyHtml, /class="dsh-wx-close"/);
  assert.match(emptyHtml, /petWeather\.close\(\)/);
  const source = fs.readFileSync(path.join(repo, 'runtime', 'electron-helper', 'main', 'weather-window.js'), 'utf8');
  assert.equal(source.includes("win.once('blur'"), false, 'окно не закрывается при потере фокуса');
  assert.match(source, /const AUTO_HIDE_MS = 10000/);
  assert.match(source, /payload\.displaySeconds/);
  assert.match(source, /if \(!\(entry\.autoHideMs > 0\)\) return;/);
  assert.match(source, /entry\.timer = setTimeout/);
  assert.match(source, /if \(entry\.expanded\) clearAutoHide\(entry\); else armAutoHide\(entry\)/);
  assert.match(source, /pet:weather-close/);
  const preload = fs.readFileSync(path.join(repo, 'runtime', 'electron-helper', 'weather-preload.js'), 'utf8');
  assert.match(preload, /close\(\) \{ ipcRenderer\.send\('pet:weather-close'\); \}/);

  const sandbox = { URL, URLSearchParams, console };
  vm.runInNewContext(fs.readFileSync(path.join(repo, 'runtime', 'electron-helper', 'shared-core.js'), 'utf8') + ';globalThis.__shared = PetShared;', sandbox);
  const shared = sandbox.__shared;
  const parsed = shared.readEnv({ data: { petId: 'main', ts: 1, city: 'Красноярск', displaySeconds: 0 } });
  assert.equal(parsed.displaySeconds, 0, 'нулевая длительность сохраняется в событии окружения');
  const parsedTimed = shared.readEnv({ data: { petId: 'main', ts: 1, city: 'Красноярск', displaySeconds: 7 } });
  assert.equal(parsedTimed.displaySeconds, 7);
});

test('Валера: настройки расписания погоды и нулевой длительности проходят через конфиг', () => {
  const indexSrc = fs.readFileSync(path.join(repo, 'lib', 'index.js'), 'utf8');
  const clientSrc = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  assert.match(indexSrc, /case "environmentPeriodMinutes"/);
  assert.match(indexSrc, /case "environmentDurationSeconds"/);
  assert.match(indexSrc, /periodMinutes <= 0 \|\| schedule\.durationSeconds <= 0/);
  assert.match(indexSrc, /displaySeconds: current\.durationSeconds/);
  assert.match(indexSrc, /displaySeconds\n\t}\);/);
  assert.match(clientSrc, /environmentPeriodMinutes: fields\.environmentPeriodMinutes/);
  assert.match(clientSrc, /environmentDurationSeconds: fields\.environmentDurationSeconds/);
  assert.match(clientSrc, /if \(!\(hideMs > 0\)\) return;/);
});

test('Валера: настольное окно погоды ставит таймер по displaySeconds и не ставит при 0', () => {
  const require = createRequire(import.meta.url);
  const weatherWindow = require('../runtime/electron-helper/main/weather-window.js');
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  const delays = [];
  class FakeBrowserWindow {
    constructor() {
      this.id = Math.floor(Math.random() * 1e6) + 10;
      this.webContents = { id: this.id + 1 };
    }
    isDestroyed() { return false; }
    setAlwaysOnTop() {}
    setSkipTaskbar() {}
    once() {}
    loadURL() { return Promise.resolve(); }
    showInactive() {}
    getBounds() { return { x: 0, y: 0, width: 400, height: 400 }; }
    setBounds() {}
    destroy() {}
  }
  const parentWin = { id: 90001, isDestroyed: () => false, getBounds: () => ({ x: 100, y: 100, width: 500, height: 500 }), once() {}, removeListener() {} };
  const screen = { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) };
  global.setTimeout = (fn, ms) => { delays.push(ms); return delays.length; };
  global.clearTimeout = () => {};
  global.setInterval = () => 1;
  global.clearInterval = () => {};
  try {
    weatherWindow.showWeatherWindow({ BrowserWindow: FakeBrowserWindow, screen, parentWin, payload: { city: 'Красноярск', displaySeconds: 7 } });
    assert.deepEqual(delays, [7000], 'таймер автозакрытия равен displaySeconds * 1000');
    delays.length = 0;
    weatherWindow.showWeatherWindow({ BrowserWindow: FakeBrowserWindow, screen, parentWin, payload: { city: 'Красноярск', displaySeconds: 0 } });
    assert.deepEqual(delays, [], 'при displaySeconds = 0 таймер автозакрытия не ставится');
  } finally {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
  }
});
