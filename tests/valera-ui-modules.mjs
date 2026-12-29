// Интеграционный тест модульных окон Валеры: дела, заметки, диалог, чат и единый glass-слой.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const hasPlaywright = fs.existsSync(path.join(repo, 'node_modules', 'playwright', 'package.json'));
const hasEdge = fs.existsSync(edge);

test('Валера: дела, заметки, диалог и чат как модули ValeraWindows в общем glass-стиле', { skip: !(hasEdge && hasPlaywright) }, async () => {
  const client = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
  const slice = (start, end) => {
    const i = client.indexOf(start);
    const j = client.indexOf(end, i + 1);
    assert.ok(i >= 0 && j > i, 'не найден регион ' + start + ' .. ' + end);
    return client.slice(i, j);
  };
  const winSrc = slice('//#region src/client/valera/windows.ts', '//#region src/client/bubble.ts');
  const todoNoteSrc = slice('//#region src/shared/todo/types.ts', '//#region src/shared/avatar.ts');
  const chatSrc = slice('//#region src/shared/hear.ts', '//#region src/client/file-drop.ts');
  assert.match(winSrc, /function registerValeraCoreWindows/);
  assert.match(winSrc, /id: "todo"/);
  assert.match(winSrc, /id: "notes"/);
  assert.match(winSrc, /id: "dialogue"/);
  assert.match(winSrc, /id: "chat"/);
  assert.match(winSrc, /injectValeraUiCss\(\)/);
  assert.match(client, /if \(w && w\.has\("todo"\)\)/);
  assert.match(client, /windowApi\(\)/);
  assert.equal(client.includes('weatherWindow: h('), false, 'погода больше не монтируется в карточке аватара');
  assert.match(client, /dsh-pet-bubble\.dsh-pet-bubble\{[^}]*backdrop-filter:blur/, 'облачка используют glass-слой');
  assert.match(client, /#valera-wake-status\.vwm-voice-pill\{[^}]*backdrop-filter:blur/, 'голосовая плашка использует glass-слой');
  assert.match(client, /dsh-pet-radial \.dsh-pet-radial__item\{[^}]*backdrop-filter:blur/, 'меню использует glass-слой');

  const pwPkg = JSON.parse(fs.readFileSync(path.join(repo, 'node_modules', 'playwright', 'package.json'), 'utf8'));
  const pwEntry = path.resolve(path.join(repo, 'node_modules', 'playwright'), pwPkg.main);
  const { chromium } = await import(pathToFileURL(pwEntry).href);
  const browser = await chromium.launch({ executablePath: edge, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.stack ? e.stack : e)));
    const css = ':root{--dsw-alias-bg-layer-1:#151922;--dsw-alias-label-primary:#f2f6ff;--dsw-alias-label-secondary:#a9b0bb;--dsw-font-family:"Segoe UI",system-ui,sans-serif}*{box-sizing:border-box}html,body{margin:0;height:100%;background:radial-gradient(circle at 72% 18%,#243955 0,#11151d 45%,#090b10 100%);color:#f2f6ff;font-family:"Segoe UI",system-ui,sans-serif;overflow:hidden}';
    await page.setContent('<!doctype html><html lang="ru"><head><style>' + css + '</style></head><body><div class="dsh-pet-hit" data-pet-id="main" style="position:fixed;left:1050px;top:150px;width:120px;height:110px"></div></body></html>');
    const stub = 'const ROUTE_PATH="/dsh-pet-7340"; const IMAGE_ACCEPT="image/png,image/jpeg,image/webp,image/gif"; function envIconShapes(){return [];}';
    await page.addScriptTag({ content: stub });
    await page.addScriptTag({ content: winSrc });
    await page.addScriptTag({ content: todoNoteSrc });
    await page.addScriptTag({ content: chatSrc });
    await page.evaluate(() => {
      const now = Date.now();
      const json = (value) => ({ ok: true, status: 200, json: async () => value });
      window.fetch = async (url, opts = {}) => {
        const u = String(url); const method = (opts.method || 'GET').toUpperCase();
        const todos = [
          { id: 't1', text: 'Проверить окно погоды у аватара', dueAt: now + 3600e3, done: false, createdAt: now - 9000e3, updatedAt: now, noteCount: 2 },
          { id: 't2', text: 'Собрать заметки Валеры в одно окно', dueAt: now + 86400e3, done: false, createdAt: now - 8000e3, updatedAt: now, noteCount: 1 },
          { id: 't3', text: 'Проверить голосовую плашку', dueAt: null, done: true, createdAt: now - 9000e3, updatedAt: now - 2000e3, noteCount: 0 }
        ];
        const notes = [
          { id: 'n1', title: 'Окна Валеры', body: 'Единый стиль: **liquid glass** и bento-плитки.\n\n- Погода\n- Дела\n- Заметки\n- Диалог', category: 'интерфейс', isPinned: true, isArchived: false, todoId: 't2', createdAt: now - 7000e3, updatedAt: now },
          { id: 'n2', title: 'Голос и облачка', body: 'Плашка «Слышу» и реплики выглядят как часть одной системы.', category: 'валера', isPinned: false, isArchived: false, todoId: 't3', createdAt: now - 6000e3, updatedAt: now - 1000e3 },
          { id: 'n3', title: 'Идея на потом', body: 'Добавить окно настроений.', category: null, isPinned: false, isArchived: true, todoId: null, createdAt: now - 5000e3, updatedAt: now - 5000e3 }
        ];
        if (u.includes('/todos')) {
          if (method === 'GET') return json({ ok: true, todos });
          if (method === 'DELETE') return json({ ok: true });
          return json({ ok: true, todo: todos[0] });
        }
        if (u.includes('/notes')) {
          if (method === 'GET') return json({ ok: true, notes });
          if (method === 'DELETE') return json({ ok: true });
          return json({ ok: true, note: notes[0] });
        }
        if (u.includes('/valera/tasks')) return json({ ok: true, tasks: [{ sessionId: 's1', request: 'Привести окна Валеры к единому стилю', status: 'working', statusText: 'Выполняет', replies: ['Обновил погоду и дела.'] }] });
        if (u.includes('/chat')) {
          if (method === 'POST') return json({ ok: true, kind: 'chat', text: 'Принято' });
          return json({ ok: true, messages: [{ role: 'assistant', content: 'Привет! Я Валера. Чем помочь?', ts: now - 5000 }, { role: 'user', content: 'Покажи дела и заметки в одном стиле', ts: now - 4000 }, { role: 'assistant', content: 'Готово: окна собраны в общий glass-каркас.', ts: now - 3000 }] });
        }
        return json({ ok: true });
      };
    });

    const open = (id, payload = { petId: 'main', surface: 'web' }) => page.evaluate(([pid, p]) => window.ValeraWindows.open(pid, p), [id, payload]);
    const closeAll = () => page.evaluate(() => window.ValeraWindows.closeAll());

    // Дела: модуль окна, закрытие только крестиком, переход к заметкам.
    await open('todo');
    await page.waitForSelector('.vwm-window[data-valera-window="todo"].is-ready');
    await page.waitForFunction(() => document.querySelector('.vwm-window[data-valera-window="todo"]')?.textContent.includes('Проверить окно погоды у аватара'));
    const todo = await page.evaluate(() => {
      const win = document.querySelector('.vwm-window[data-valera-window="todo"]');
      const r = win.getBoundingClientRect();
      return { title: win.querySelector('.vwm-title')?.textContent, kicker: win.querySelector('.vwm-kicker')?.textContent, closeVisible: !!win.querySelector('.vwm-close')?.offsetParent, innerCloseHidden: getComputedStyle(win.querySelector('.dsh-pet-todo-close')).display === 'none', color: getComputedStyle(win.querySelector('.dsh-pet-todo-text')).color, width: r.width, backdrop: getComputedStyle(win).backdropFilter || getComputedStyle(win).webkitBackdropFilter, lastStyle: [...document.head.querySelectorAll('style')].pop() === document.querySelector('style[data-plugin-css="dsh-pet/ui"]') };
    });
    assert.equal(todo.title, 'Дела');
    assert.equal(todo.kicker, 'Валера · дела');
    assert.equal(todo.closeVisible, true);
    assert.equal(todo.innerCloseHidden, true, 'внутренний крестик панели скрыт, закрытие — общим крестиком окна');
    assert.notEqual(todo.color, 'rgb(43, 43, 43)', 'текст панели перекрашен под тему');
    assert.ok(todo.width >= 420 && todo.width <= 440);
    assert.match(todo.backdrop, /blur/, 'окно использует стеклянный backdrop');
    assert.equal(todo.lastStyle, true, 'общий UI-слой подключается последним и перекрывает базовые стили');
    await page.mouse.click(40, 800);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('todo')), true, 'клик вне окна не закрывает дела');
    await page.locator('.dsh-pet-todo-jump').click();
    await page.waitForSelector('.vwm-window[data-valera-window="notes"].is-ready');
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('todo')), false, 'переход из дел в заметки закрывает окно дел');
    await page.waitForFunction(() => document.querySelector('.vwm-window[data-valera-window="notes"]')?.textContent.includes('Окна Валеры'));

    // Заметки: стеклянные строки-bento, открытие заметки, переход к делам и крестик.
    const notes = await page.evaluate(() => {
      const win = document.querySelector('.vwm-window[data-valera-window="notes"]');
      const row = win.querySelector('.dsh-pet-note-row');
      const close = win.querySelector('.dsh-pet-note-iconbtn[aria-label="Закрыть панель заметок"]');
      return { rows: win.querySelectorAll('.dsh-pet-note-row').length, rowRadius: getComputedStyle(row).borderRadius, rowBg: getComputedStyle(row).backgroundColor, closeHidden: getComputedStyle(close).display === 'none', jumpVisible: !!win.querySelector('.dsh-pet-note-iconbtn[aria-label="Открыть панель дел"]') };
    });
    assert.equal(notes.rows, 2);
    assert.ok(parseFloat(notes.rowRadius) >= 12, 'строки заметок оформлены как bento-плитки');
    assert.notEqual(notes.rowBg, 'rgba(0, 0, 0, 0)');
    assert.equal(notes.closeHidden, true);
    assert.equal(notes.jumpVisible, true);
    await page.locator('.dsh-pet-note-row').first().click();
    await page.waitForFunction(() => {
      const win = document.querySelector('.vwm-window[data-valera-window="notes"]');
      const detail = win?.querySelector('.dsh-pet-note-view.is-on .dsh-pet-note-titleinput');
      return !!detail && detail.value === 'Окна Валеры';
    });
    await page.locator('.dsh-pet-note-iconbtn[aria-label="Вернуться к списку заметок"]').click();
    await page.waitForSelector('.dsh-pet-note-list:not([hidden])');
    await page.locator('.dsh-pet-note-iconbtn[aria-label="Открыть панель дел"]').click();
    await page.waitForSelector('.vwm-window[data-valera-window="todo"].is-ready');
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('notes')), false, 'возврат к делам закрывает заметки');
    await page.locator('.vwm-window[data-valera-window="todo"] .vwm-close').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window[data-valera-window="todo"]'));

    // Диалог: история, задачи, поле ввода, клик вне окна не закрывает, крестик закрывает.
    await open('dialogue', { petId: 'main', surface: 'web' });
    await page.waitForSelector('.vwm-window[data-valera-window="dialogue"].is-ready');
    await page.waitForFunction(() => document.querySelector('.vwm-window[data-valera-window="dialogue"]')?.textContent.includes('Привет! Я Валера'));
    await page.waitForFunction(() => document.querySelector('.dsh-pet-dialogue-tasks')?.textContent.includes('Привести окна Валеры'));
    const dialog = await page.evaluate(() => {
      const win = document.querySelector('.vwm-window[data-valera-window="dialogue"]');
      const history = win.querySelector('.dsh-pet-dialogue-history');
      const user = win.querySelector('.dsh-pet-dialogue-msg.is-user');
      const assistant = win.querySelector('.dsh-pet-dialogue-msg.is-assistant');
      const rect = win.getBoundingClientRect();
      return { messages: history.querySelectorAll('.dsh-pet-dialogue-msg').length, input: !!win.querySelector('.dsh-pet-chat-input'), userBg: getComputedStyle(user).backgroundColor, assistantBg: getComputedStyle(assistant).backgroundColor, top: rect.top, bottom: rect.bottom, viewportH: window.innerHeight };
    });
    assert.equal(dialog.messages, 3);
    assert.equal(dialog.input, true);
    assert.ok(dialog.userBg.startsWith('rgb(') && !dialog.userBg.includes('255, 255, 255'), 'сообщение пользователя залито акцентом');
    assert.ok(dialog.top >= 11 && dialog.bottom <= dialog.viewportH - 11, 'окно диалога вписано в экран: ' + JSON.stringify(dialog));
    await page.mouse.click(40, 850);
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('dialogue')), true, 'клик вне диалога не закрывает его');
    await page.locator('.vwm-window[data-valera-window="dialogue"] .vwm-close').click();
    await page.waitForFunction(() => !document.querySelector('.vwm-window[data-valera-window="dialogue"]'));

    // Быстрый чат — тоже окно; input и кнопки на месте; closeAll закрывает всё.
    await open('chat', { petId: 'main', surface: 'web' });
    await page.waitForSelector('.vwm-window[data-valera-window="chat"] .dsh-pet-chat-input');
    const chatInfo = await page.evaluate(() => { const win = document.querySelector('.vwm-window[data-valera-window="chat"]'); const input = win.querySelector('.dsh-pet-chat-input'); return { hasInput: !!input, buttons: win.querySelectorAll('.dsh-pet-chat-btn').length, static: getComputedStyle(win.querySelector('.dsh-pet-chat')).position }; });
    assert.equal(chatInfo.hasInput, true);
    assert.ok(chatInfo.buttons >= 3);
    assert.equal(chatInfo.static, 'static');
    await open('notes', {});
    await page.waitForSelector('.vwm-window[data-valera-window="notes"]');
    await closeAll();
    await page.waitForFunction(() => !document.querySelector('.vwm-window'));
    assert.equal(await page.evaluate(() => window.ValeraWindows.isOpen('chat') || window.ValeraWindows.isOpen('notes')), false);

    // Привязка к аватару и стили облачка/плашки проверяются на статичном HUD.
    const hud = await page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = '<div class="dsh-pet-bubble dsh-pet-whisper is-on" style="--f:20px;--f0:20px;position:fixed;left:400px;top:620px"><div>Проверка облачка</div></div><div id="valera-wake-status" class="vwm-voice-pill" data-phase="listening" style="position:fixed;left:400px;top:720px;display:inline-flex">Слышу</div>';
      document.body.appendChild(host);
      const bubble = host.querySelector('.dsh-pet-bubble');
      const pill = host.querySelector('#valera-wake-status');
      const bs = getComputedStyle(bubble); const ps = getComputedStyle(pill);
      return { bubbleBackdrop: bs.backdropFilter || bs.webkitBackdropFilter, bubbleRadius: parseFloat(bs.borderRadius), bubbleBorder: bs.borderColor, pillBackdrop: ps.backdropFilter || ps.webkitBackdropFilter, pillRadius: parseFloat(ps.borderRadius), pillColor: ps.color };
    });
    assert.match(hud.bubbleBackdrop, /blur/);
    assert.ok(hud.bubbleRadius >= 15);
    assert.match(hud.pillBackdrop, /blur/);
    assert.ok(hud.pillRadius >= 999);
    assert.notEqual(hud.pillColor, 'rgb(191, 238, 224)', 'цвет голосовой плашки берётся из общей темы');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
