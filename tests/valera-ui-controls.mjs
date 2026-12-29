// Управление Валерой: компактные переключатели в левой панели и круговое меню у аватара.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const hasPlaywright = fs.existsSync(path.join(repo, 'node_modules', 'playwright', 'package.json'));
const hasEdge = fs.existsSync(edge);

function extractBalanced(source, start) {
  let i = source.indexOf('{', start);
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced brace');
}

test('Валеры: переключатели в левой панели и круговое меню с пиктограммами', { skip: !(hasEdge && hasPlaywright) }, async () => {
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  const cssStart = client.indexOf('const MENU_CSS = [');
  const cssEnd = client.indexOf('//#endregion', cssStart);
  assert.ok(cssStart >= 0 && cssEnd > cssStart);
  const menuCssSrc = client.slice(cssStart, cssEnd);
  const radialStart = client.indexOf('const RADIAL_ICON_PATHS = {');
  const radialEnd = client.indexOf('//#region src/shared/tooltip.ts', radialStart);
  assert.ok(radialStart >= 0 && radialEnd > radialStart);
  const radialSrc = client.slice(radialStart, radialEnd);
  const sidebarStart = client.indexOf('  function installSidebarSwitches() {');
  assert.ok(sidebarStart >= 0);
  const sidebarSrc = extractBalanced(client, sidebarStart);
  // Справка для читателя теста: меню открывается наведением 250 мс или левым кликом, правая кнопка отключена.
  assert.match(client, /hoverMenuTimer = window\.setTimeout\(\(\) => \{[\s\S]{0,220}\}, 250\);/);
  assert.match(client, /entry\.toggleMenu\(\);/);
  assert.match(client, /const handleContextMenu = \(e\) => \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*\};/);
  assert.match(client, /typeof menu\.isPointerInside === "function" \? menu\.isPointerInside\(\) : false/);
  assert.match(client, /protectHalfW,/);
  assert.match(client, /valeraFigureBox\(stage\(\)\)/);

  const pwPkg = JSON.parse(fs.readFileSync(path.join(repo, 'node_modules', 'playwright', 'package.json'), 'utf8'));
  const pwEntry = path.resolve(path.join(repo, 'node_modules', 'playwright'), pwPkg.main);
  const { chromium } = await import(pathToFileURL(pwEntry).href);
  const browser = await chromium.launch({ executablePath: edge, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 780 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const baseCss = ':root{--dsw-alias-bg-layer-1:#1b1d22;--dsw-alias-bg-layer-2:#252830;--dsw-alias-border-l2:rgba(255,255,255,.16);--dsw-alias-label-primary:#f1f3f5;--dsw-alias-label-secondary:#a9b0bb;--dsw-alias-label-tertiary:#7d8590;--dsw-alias-interactive-bg-active:rgba(255,255,255,.06);--dsw-alias-interactive-bg-hover:rgba(255,255,255,.1);--dsw-alias-state-business-primary:#6ea8ff;--dsw-font-family:\'Segoe UI\',system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;background:#14161a;color:#f1f3f5;font-family:\'Segoe UI\',system-ui,sans-serif}';
    await page.setContent('<!doctype html><html><head><style>' + baseCss + '</style></head><body><div id="app"></div></body></html>');
    await page.addScriptTag({ content: menuCssSrc + '\n;(function(){ const s=document.createElement("style"); s.textContent=MENU_CSS; document.head.appendChild(s); })();' });
    await page.addScriptTag({ content: radialSrc });
    await page.evaluate(() => {
      document.getElementById('app').innerHTML = '<div style="width:340px;padding:18px 12px;background:#17191e;min-height:780px"><div class="panelEntry"><button class="panelRow" type="button" aria-label="Валера" style="display:flex;align-items:center;gap:10px;width:100%;height:32px;padding:0 10px;border:0;border-radius:8px;background:rgba(110,168,255,.08);color:#f1f3f5;font:inherit;font-size:14px"><span class="panelGlyph" style="display:inline-flex;width:16px;height:16px"><svg viewBox="0 0 16 16" width="16" height="16" data-dsh-panel-entry="valera"><path d="M2 3h12v9H4z"/></svg></span><span class="panelTitle" style="flex:1;text-align:left">Валера</span><span class="panelTrailing"></span></button></div></div><div id="pet-anchor" style="position:absolute;left:600px;top:260px;width:180px;height:150px"></div>';
      window.__auditor = { power: true, fullAccess: false };
      window.__master = true;
      window.__pinned = false;
      window.__valeraControl = {
        setEnabled(v) { window.__master = v; },
        isPinned() { return window.__pinned === true; },
        setPinned(v) { window.__pinned = v === true; }
      };
      window.fetchValeraAuditor = async () => ({ auditor: { ...window.__auditor } });
      window.patchValeraAuditor = async (patch) => { Object.assign(window.__auditor, patch || {}); if (window.__auditor.power === false) window.__auditor.fullAccess = false; return { auditor: { ...window.__auditor } }; };
      window.fetch = async (url, opts) => {
        if (String(url).includes('/admin/auditor')) {
          if (opts && opts.method === 'POST') { Object.assign(window.__auditor, JSON.parse(opts.body || '{}')); if (window.__auditor.power === false) window.__auditor.fullAccess = false; }
          return { ok: true, json: async () => ({ ok: true, status: { auditor: { ...window.__auditor } } }) };
        }
        throw new Error('unexpected fetch ' + url);
      };
    });
    await page.addScriptTag({ content: 'var STORE_AUDITOR_PATH = "/dsh-pet-7340/admin/auditor"; var masterEnabled = true; function setMasterEnabled(next){ masterEnabled = next === true; window.__master = masterEnabled; }\n' + sidebarSrc + '\nwindow.__uninstallSidebar = installSidebarSwitches();' });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.dsh-pet-sidebar-switches')).display === 'flex');
    const state = () => page.evaluate(() => ({
      power: document.querySelector('[data-valera-sidebar-toggle=power]').textContent,
      admin: document.querySelector('[data-valera-sidebar-toggle=admin]').textContent,
      powerChecked: document.querySelector('[data-valera-sidebar-toggle=power]').getAttribute('aria-checked'),
      adminChecked: document.querySelector('[data-valera-sidebar-toggle=admin]').getAttribute('aria-checked'),
      adminDisabled: document.querySelector('[data-valera-sidebar-toggle=admin]').disabled,
      server: { ...window.__auditor }, master: window.__master
    }));
    let s = await state();
    assert.equal(s.power, 'вкл'); assert.equal(s.powerChecked, 'true');
    assert.equal(s.admin, 'не админ'); assert.equal(s.adminChecked, 'false'); assert.equal(s.adminDisabled, false);
    await page.click('[data-valera-sidebar-toggle=admin]');
    await page.waitForFunction(() => document.querySelector('[data-valera-sidebar-toggle=admin]').getAttribute('aria-checked') === 'true');
    s = await state();
    assert.equal(s.admin, 'админ'); assert.equal(s.adminChecked, 'true'); assert.equal(s.server.fullAccess, true);
    await page.click('[data-valera-sidebar-toggle=power]');
    await page.waitForFunction(() => document.querySelector('[data-valera-sidebar-toggle=power]').getAttribute('aria-checked') === 'false');
    s = await state();
    assert.equal(s.power, 'выкл'); assert.equal(s.powerChecked, 'false'); assert.equal(s.master, false);
    assert.equal(s.admin, 'не админ'); assert.equal(s.adminChecked, 'false'); assert.equal(s.adminDisabled, true);
    assert.deepEqual(s.server, { power: false, fullAccess: false });
    await page.click('[data-valera-sidebar-toggle=power]');
    await page.waitForFunction(() => document.querySelector('[data-valera-sidebar-toggle=power]').getAttribute('aria-checked') === 'true');

    const radial = await page.evaluate(() => {
      window.__auditor = { power: true, fullAccess: false };
      window.__actions = [];
      const hit = document.getElementById('pet-anchor').getBoundingClientRect();
      window.__anchor = { x: hit.left + hit.width / 2, y: hit.top + hit.height / 2 };
      window.__menu = mountRadialMenu({ tree: [
        { action: 'valera-power', role: 'switch', icon: 'power', title: 'Валера', label: 'Валера' },
        { action: 'valera-admin', role: 'switch', icon: 'shield', title: 'Админ', label: 'Админ' },
        { action: 'valera-pin', role: 'switch', icon: 'pin', title: 'Булавка', label: 'Булавка' },
        { label: 'Погода', title: 'Погода', action: 'show-environment', icon: 'weather' },
        { label: 'Дела', title: 'Дела', action: 'todo', icon: 'todo' },
        { label: 'Заметки', title: 'Заметки', action: 'note', icon: 'note' },
        { label: 'Мысли вслух', title: 'Мысли вслух', action: 'whisper', icon: 'whisper' },
        { label: 'Диалог', title: 'Диалог', action: 'valera-dialog', icon: 'dialog' },
      ], x: window.__anchor.x, y: window.__anchor.y, onAction: (n) => window.__actions.push(n.action), onClose: () => { window.__menuClosed = true; } });
      return { count: document.querySelectorAll('.dsh-pet-radial__item').length, labels: [...document.querySelectorAll('.dsh-pet-radial__label')].map((e) => e.textContent), svgs: document.querySelectorAll('.dsh-pet-radial__item svg').length, states: [...document.querySelectorAll('.dsh-pet-radial__state')].map((e) => e.textContent) };
    });
    assert.equal(radial.count, 8); assert.equal(radial.svgs, 8);
    assert.deepEqual(radial.labels, ['Валера', 'Админ', 'Булавка', 'Погода', 'Дела', 'Заметки', 'Мысли вслух', 'Диалог']);
    assert.deepEqual(radial.states, ['включена', 'режим выключен', 'свободен']);
    await page.waitForTimeout(320); // анимация появления 160 мс + задержки
    const geometry = await page.evaluate(() => {
      const root = document.querySelector('.dsh-pet-radial');
      const centerX = Number(root.dataset.valeraRadialCenterX), centerY = Number(root.dataset.valeraRadialCenterY);
      const items = [...document.querySelectorAll('.dsh-pet-radial__item')].map((el) => {
        const r = el.getBoundingClientRect();
        const lab = el.querySelector('.dsh-pet-radial__label');
        const st = el.querySelector('.dsh-pet-radial__state');
        return { action: el.dataset.valeraRadialAction, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, labelOverflow: lab ? lab.scrollWidth - lab.clientWidth : 0, stateOverflow: st ? st.scrollWidth - st.clientWidth : 0 };
      });
      return { centerX, centerY, anchor: window.__anchor, radius: Number(root.dataset.valeraRadialRadius), items };
    });
    assert.ok(Math.abs(geometry.centerX - geometry.anchor.x) < 0.02 && Math.abs(geometry.centerY - geometry.anchor.y) < 0.02, 'центр меню не совпал с центром фигуры');
    assert.ok(geometry.radius > 100 && geometry.radius < 190, 'радиус меню должен быть компактным и не пересекать аватар: ' + geometry.radius);
    for (const item of geometry.items) {
      assert.ok(Math.abs(item.w - 88) < 1.01 && Math.abs(item.h - 60) < 1.01, 'компактная кнопка 88×60: ' + JSON.stringify(item));
      assert.ok(item.labelOverflow <= 0, 'подпись обрезана на ' + item.action + ': ' + item.labelOverflow);
      assert.ok(item.stateOverflow <= 0, 'состояние обрезано на ' + item.action + ': ' + item.stateOverflow);
      const dx = Math.abs(item.x - geometry.centerX), dy = Math.abs(item.y - geometry.centerY);
      const overlap = dx < item.w / 2 + 70 && dy < item.h / 2 + 70;
      assert.equal(overlap, false, 'пункт перекрывает аватар 140×140: ' + JSON.stringify(item));
      assert.ok(item.x - item.w / 2 >= 0 && item.x + item.w / 2 <= 1180 && item.y - item.h / 2 >= 0 && item.y + item.h / 2 <= 780, 'пункт вышел за экран');
    }
    // Наведение не должно убирать фон: подсвечивается только рамка, фон и цвет текста остаются прежними и непрозрачными.
    const adminStyle = () => page.evaluate(() => {
      const el = document.querySelector('[data-valera-radial-action=valera-admin]');
      const cs = getComputedStyle(el);
      return { background: cs.backgroundColor, color: cs.color, border: cs.borderTopColor };
    });
    const styleBefore = await adminStyle();
    assert.equal(styleBefore.background, 'rgb(36, 39, 46)');
    assert.equal(styleBefore.color, 'rgb(241, 243, 245)');
    await page.hover('[data-valera-radial-action=valera-admin]');
    await page.waitForTimeout(240);
    const styleAfter = await adminStyle();
    assert.equal(styleAfter.background, styleBefore.background, 'фон пункта не должен меняться/исчезать при наведении');
    assert.equal(styleAfter.color, styleBefore.color, 'цвет текста не должен меняться при наведении');
    assert.notEqual(styleAfter.border, styleBefore.border, 'рамка выбранного пункта должна подсвечиваться');
    await page.click('[data-valera-radial-action=valera-admin]');
    await page.waitForFunction(() => document.querySelector('[data-valera-radial-action=valera-admin]').getAttribute('aria-checked') === 'true');
    assert.equal(await page.textContent('[data-valera-radial-action=valera-admin] .dsh-pet-radial__state'), 'режим включён');
    // Булавка: кнопка-переключатель в круговом меню, фиксирует позицию и показывает состояние.
    await page.click('[data-valera-radial-action=valera-pin]');
    await page.waitForFunction(() => document.querySelector('[data-valera-radial-action=valera-pin]').getAttribute('aria-checked') === 'true');
    assert.equal(await page.evaluate(() => window.__pinned), true);
    assert.equal(await page.textContent('[data-valera-radial-action=valera-pin] .dsh-pet-radial__state'), 'закреплён');
    await page.click('[data-valera-radial-action=valera-pin]');
    await page.waitForFunction(() => document.querySelector('[data-valera-radial-action=valera-pin]').getAttribute('aria-checked') === 'false');
    assert.equal(await page.evaluate(() => window.__pinned), false);
    assert.equal(await page.textContent('[data-valera-radial-action=valera-pin] .dsh-pet-radial__state'), 'свободен');
    await page.click('[data-valera-radial-action=note]');
    await page.waitForFunction(() => !document.querySelector('.dsh-pet-radial'));
    assert.deepEqual(await page.evaluate(() => window.__actions), ['note']);
    await page.evaluate(() => { window.__auditor = { power: true, fullAccess: true }; const hit = document.getElementById('pet-anchor').getBoundingClientRect(); window.__menu = mountRadialMenu({ tree: [ { action: 'valera-power', role: 'switch', icon: 'power', title: 'Валера' }, { action: 'valera-admin', role: 'switch', icon: 'shield', title: 'Админ' } ], x: hit.left + hit.width / 2, y: hit.top + hit.height / 2, onAction(){}, onClose(){ window.__menuClosedPower = true; } }); });
    await page.waitForFunction(() => document.querySelector('[data-valera-radial-action=valera-power]').getAttribute('aria-checked') === 'true');
    await page.click('[data-valera-radial-action=valera-power]');
    await page.waitForFunction(() => !document.querySelector('.dsh-pet-radial'));
    const off = await page.evaluate(() => ({ master: window.__master, server: { ...window.__auditor }, closed: window.__menuClosedPower === true }));
    assert.equal(off.master, false); assert.equal(off.closed, true); assert.deepEqual(off.server, { power: false, fullAccess: false });
    // Удержание меню при медленном переводе мыши от центра к пункту: зона вокруг центра не даёт меню пропасть.
    const keepRadius = await page.evaluate(() => {
      window.__zone = { enter: 0, leave: 0 };
      const tree = [
        { action: 'valera-power', role: 'switch', icon: 'power', title: 'Валера', label: 'Валера' },
        { action: 'valera-admin', role: 'switch', icon: 'shield', title: 'Админ', label: 'Админ' },
        { label: 'Погода', title: 'Погода', action: 'show-environment', icon: 'weather' },
        { label: 'Дела', title: 'Дела', action: 'todo', icon: 'todo' },
        { label: 'Заметки', title: 'Заметки', action: 'note', icon: 'note' },
        { label: 'Мысли вслух', title: 'Мысли вслух', action: 'whisper', icon: 'whisper' },
        { label: 'Диалог', title: 'Диалог', action: 'valera-dialog', icon: 'dialog' },
      ];
      window.__zoneMenu = mountRadialMenu({ tree, x: 300, y: 300, protectHalfW: 70, protectHalfH: 70, onAction(){}, onClose(){}, onMenuEnter: () => { window.__zone.enter += 1; }, onMenuLeave: () => { window.__zone.leave += 1; } });
      return window.__zoneMenu.layout.keepRadius;
    });
    await page.mouse.move(300, 300);
    await page.mouse.move(300, 300 + Math.round(keepRadius * 0.55), { steps: 12 });
    await page.waitForTimeout(500);
    let zone = await page.evaluate(() => ({ inside: window.__zoneMenu.isPointerInside(), leave: window.__zone.leave, enter: window.__zone.enter, exists: !!document.querySelector('.dsh-pet-radial') }));
    assert.equal(zone.exists, true); assert.equal(zone.inside, true); assert.equal(zone.leave, 0); assert.ok(zone.enter > 0);
    await page.mouse.move(300 + Math.ceil(keepRadius + 90), 300, { steps: 10 });
    await page.waitForTimeout(80);
    zone = await page.evaluate(() => ({ inside: window.__zoneMenu.isPointerInside(), leave: window.__zone.leave }));
    assert.equal(zone.inside, false); assert.ok(zone.leave >= 1);
    await page.evaluate(() => window.__zoneMenu.close());
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
