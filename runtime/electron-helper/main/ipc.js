'use strict';
const { BrowserWindow, desktopCapturer, screen } = require('electron');
const { activateLinuxBrowser } = require('../linux-activate.js');
const { decideWindowIgnore } = require('../pointer-target.js');
const { showWeatherWindow, registerWeatherIpc } = require('./weather-window.js');
/**
 * Завершение рендеринга основного процесса Следующее окно ipc: Валера 133, Статус рейса, Переадресация при коллизиях, Переворот проникновения, Договор аренды, и недесктопная форма«Открыть сайт 2». 
 *
 * Единственная запись о состоянии окна- windows Метод экспорта модуля такой же, как и state; Этот модуль сам по себе не сохраняет никакого статуса. 
 * @module dsh-pet/runtime/electron-helper/main/ipc
 */

/**
 * Зарегистрировать все ipc Процессор. 
 *
 * @param deps.ipcMain - Electron ipcMain. 
 * @param deps.petWindows - Возможности окна (state и метод). 
 * @param deps.shell - Electron shell (Открыть сайт). 
 * @param deps.openTarget - Назначение первого пункта меню: Только web Форма требует активации браузера после открытия сайта.; Вызов окна в форме рабочего стола не проходит через основной процесс (См. host/reveal.ts). 
 * @param deps.petRoute - Префикс маршрутизации домашних животных. 
 */
function registerIpc({ ipcMain, petWindows, shell, openTarget, petRoute }) {
  registerWeatherIpc(ipcMain);
  // Следовать за окном домашних животных: renderer Сообщать положение области содержимого окна кадр за кадром/Размер 2
  ipcMain.on('pet:set-bounds', (event, bounds) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const x = Number(bounds?.x);
    const y = Number(bounds?.y);
    const width = Number(bounds?.width);
    const height = Number(bounds?.height);
    if (![x, y, width, height].every(Number.isFinite)) return;
    // Дедупликация должна сравнивать значение нашего последнего запроса., Никогда не принимайте это win.getContentBounds() значение считывания для сравнения: 
    // На масштабируемых экранах DIP↔Физический маршрут туда и обратно имеет округление наружу и округление источника., Значение считывания никогда не бывает равным установленному значению., Удаление дубликатов никогда не вступит в силу.. 
    const rect = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    const key = rect.x + ',' + rect.y + ',' + rect.width + ',' + rect.height;
    let boundsChanged = false;
    if (petWindows.state.lastRequestedBounds.get(win.id) !== key) {
      petWindows.state.lastRequestedBounds.set(win.id, key);
      win.setContentBounds(rect, false);
      boundsChanged = true;
    }
    // Расстояние от начала окна до начала тела (Слева 2/вкл.): Основа для определения зоны поражения. Оно больше не всегда равно значению поля.——Окно было заблокировано системой
    // Смещение основной части окна становится больше после рабочей области., Только с правой стороны«Ширина окна − Ширина корпуса − Смещение влево», Посчитайте и запишите Каждое изменение на. 
    const ml = Number(bounds?.marginL);
    const mt = Number(bounds?.marginT);
    const bodyWidth = Number(bounds?.size);
    if (Number.isFinite(ml) && Number.isFinite(mt) && Number.isFinite(bodyWidth)) {
      petWindows.state.winMargins.set(win.id, { l: ml, t: mt, r: rect.width - ml - bodyWidth });
    }
    // Electron 43 в X11 Валера 134 bounds вернет область ввода окна обратно ко всему окну., Подпись необходимо очистить и перекрасить ShapeInput
    petWindows.syncWindowShape?.(win, { bounds: rect, reset: boundsChanged });
    // Местоположение места столкновения должно быть ограничено левым верхним углом поля. (Сторона рендеринга явно сообщает boxX/boxY): Координаты окна = ограничивающая рамка − margin, 
    // Непосредственное получение координат окна приведет к общему несовпадению при обнаружении перекрестного окна.. 
    const petId = [...petWindows.state.windows.keys()].find((id) => petWindows.state.windows.get(id) === win);
    if (petId) {
      const bx = Number(bounds?.boxX);
      const by = Number(bounds?.boxY);
      const size = Number(bounds?.size);
      const bottomPad = Number(bounds?.bottomPad);
      const vx = Number(bounds?.vx);
      const vy = Number(bounds?.vy);
      // Местоположение 2 + Размер 2 + Зарегистрируйте скорость вместе: set-bounds Срабатывает каждый раз при изменении позиции, Размещать можно только питомцев такого размера, который может быть неподвижным.
      // Обнаружено обнаружение столкновений между окнами; Скорость — это значение, сообщаемое стороной рендеринга. (В реальном времени в полете, Все еще 2/Перетащите = 0), После приземления старая скорость не сохранится.. 
      petWindows.updatePetState(petId, {
        x: Number.isFinite(bx) ? bx : x,
        y: Number.isFinite(by) ? by : y,
        size: Number.isFinite(size) && size > 0 ? size : petWindows.state.petStates.get(petId)?.size || 0,
        bottomPad:
          Number.isFinite(bottomPad) && bottomPad > 0
            ? bottomPad
            : petWindows.state.petStates.get(petId)?.bottomPad || 0,
        vx: Number.isFinite(vx) ? vx : 0,
        vy: Number.isFinite(vy) ? vy : 0,
      });
    }
  });

  // Пересылка результатов коллизий: Летающее боковое окно обнаружило столкновение targetId → Поставьте результат импульса (Целевая новая начальная скорость)вперед к целевому окну
  ipcMain.on('pet:collide-result', (event, payload) => {
    const targetId = payload && typeof payload === 'object' ? String(payload.targetId || '') : '';
    const vx = Number(payload?.vx);
    const vy = Number(payload?.vy);
    if (!targetId || !Number.isFinite(vx) || !Number.isFinite(vy)) return;
    const targetWin = petWindows.state.windows.get(targetId);
    if (targetWin && !targetWin.isDestroyed()) {
      // impact: Пострадавшая группа также должна выполнить анимацию столкновения. (Сыграйте в свою собственную игру вместе с летающей группой, Независимое охлаждение)
      targetWin.webContents.send('pet:hit', { vx, vy, impact: payload.impact === true });
    }
  });

  // Нажмите, чтобы пролистать: Сторона рендеринга сообщает, когда курсор входит в область попадания тела и выходит из нее.; Остается при проникновении forward. 
  // Просмотр опроса также требует того же выхода. setWindowIgnore, Два канала имеют одно и то же состояние зеркала. 
  ipcMain.on('pet:set-interactive', (event, interactive) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const input = petWindows.state.inputRegions.get(win.id);
    // Старая сторона рендеринга menuOpen/chatOpen Охранник запросит, чтобы все окно было интерактивным; Это основано на реальном курсоре и прямоугольнике управления.. 
    const ignoring =
      interactive && input && petWindows.state.inputBusy.get(win.id)
        ? decideWindowIgnore(
            win.getContentBounds(),
            screen.getCursorScreenPoint(),
            false,
            true,
            0,
            input,
            petWindows.state.winMargins.get(win.id),
          )
        : !interactive;
    petWindows.setWindowIgnore(win, ignoring);
  });

  // Перетаскивание удерживает полную аренду ввода; Меню/Диалог состоит из petWindows.state.inputRegions Ограничить взаимодействие фактическим прямоугольником управления.. 
  // Здесь хранятся только теги, Не открывайте окно напрямую——Единственный выход по-прежнему setWindowIgnore, В противном случае два канала торопятся открыть одно и то же окно.. 
  ipcMain.on('pet:input-busy', (event, busy) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    petWindows.state.inputBusy.set(win.id, !!busy);
    petWindows.syncWindowShape?.(win);
  });

  ipcMain.on('pet:input-regions', (event, input) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || !input || !Array.isArray(input.rects)) return;
    const rects = input.rects.filter(
      (r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0,
    );
    petWindows.state.inputRegions.set(win.id, { dragging: input.dragging === true, rects });
    petWindows.syncWindowShape?.(win);
  });

  // Получить поле ввода текста DOM Фокус не означает, что окно получает фокус клавиатуры.: Окно 2 showInactive отображается, Никогда не запрашивать фокус активно., 
  // Значит курсор мигает, Но кнопка падает на предыдущее окно (Linux/X11 появится на). Отправьте запрос на активацию здесь; 
  // Пропускать при фокусировке или уничтожении, Не отвлекайтесь от других приложений.. 
  // Погода: компактное окно у Валеры; клик раскрывает неделю, крестик закрывает окно.
  ipcMain.on('pet:show-weather', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    try {
      showWeatherWindow({ BrowserWindow, screen, parentWin: win, payload });
    } catch (error) {
      console.error('[dsh-pet-desktop-helper] weather window failed:', error && error.message);
    }
  });

  ipcMain.on('pet:request-keyboard-focus', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.isFocused()) return;
    win.focus();
    win.webContents.focus();
  });

  // в первом пункте меню«Открыть сайт 2»: Оставьте это в системном браузере по умолчанию. (Эквивалентная веб-страница Ctrl+Нажмите ссылку), Не создавайте отдельное окно——
  // Окно питомца представляет собой небольшое прозрачное окошко., не должен обеспечивать регулярный просмотр веб-страниц. URL Путем рендеринга стороны configUrl Вывод. 
  const openSite = (url) => {
    // Аутентифицированный сайт, внедренный хостом URL (Содержит токен запуска процесса.): DSH Только в GET / Примите это и смените браузер Cookie, 
    // голая origin Должно быть в браузере по умолчанию. 401. Состояние входа в систему, эквивалентное токену, Только если совпадает с целевым Включено, когда origin Валера 135, 
    // Никогда не позволяйте его переносить на другие сайты.; Если переменную невозможно получить, поведение такое же, как и раньше.. 
    let target = url;
    const authed = process.env.DSH_PET_SITE_URL || '';
    if (/^https?:[/][/]/.test(authed)) {
      try {
        if (new URL(authed).origin === new URL(url).origin) target = authed;
      } catch {
        /* Неправильная форма: Сохранить голый адрес (Оригинальное поведение) */
      }
    }
    shell.openExternal(target).catch((error) => {
      console.error('[dsh-pet-desktop-helper] openExternal failed:', error);
    });
  };

  // Протокол саморегистрации приложения: Выводит главное окно на передний план при запуске, Если оно не запущено, запустите его напрямую.. 
  // Только desktop Форма может быть освобождена——Протокол зарегистрирован на системном уровне, dsh web При отправке формы версия для настольного компьютера изменится. DSH Поднимитесь 2. 
  // Имя протокола определяется стороной рендеринга IPC пришел (Готовая конфигурация продукта main.revealScheme): helper Основной процесс не читает диск, И не голый HTTP
  // конфигурация извлечения Шлюз доступа——DSH разрешает только запросы с токенами.. 
  const focusDesktopApp = (scheme) => {
    const name = typeof scheme === 'string' && scheme ? scheme : '';
    if (!name) return Promise.reject(new Error('revealScheme missing'));
    return shell.openExternal(name + '://open');
  };

  // Назначение определяется формой хоста: desktop Перезвоните главному окну обратно на стойку регистрации., Чем spawn Хост 4 exe очистить 2; site — исходное поведение: 
  // Системный браузер по умолчанию для открытия сайта. 
  ipcMain.on('pet:open-site', (event, payload) => {
    const url = payload && typeof payload === 'object' ? String(payload.url || '') : '';
    if (!/^https?:[/][/]/.test(url)) return;
    if (openTarget === 'desktop') {
      const scheme = payload && typeof payload === 'object' ? payload.scheme : undefined;
      // Протокол не зарегистрирован (Зеленая версия / Реестр очищен)Когда он возвращается к открытию сайта, По крайней мере, нет"После нажатия нет ответа"
      focusDesktopApp(scheme).catch((error) => {
        console.error('[dsh-pet-desktop-helper] open reveal protocol failed, falling back to site:', error);
        openSite(url);
      });
      return;
    }
    openSite(url);
    // Активировать до того, как браузер создаст новую вкладку, будет охвачено последующими собственными оконными операциями: Подождите некоторое время, а затем позвоните на стойку регистрации.. 
    // Только 3 web форма сделать——standalone Открывает страницу локальных настроек., Семантика не«Вернуться к DSH сайт». 
    if (openTarget === 'web') {
      setTimeout(() => {
        void activateLinuxBrowser();
      }, 250);
    }
  });

  // Окно «Просто позвони», Не меняйте пункт назначения: Выводит главное окно на передний план, когда оно заблокировано другими окнами. 
  ipcMain.on('pet:focus-host', (event, payload) => {
    if (openTarget !== 'desktop') return;
    const scheme = payload && typeof payload === 'object' ? payload.scheme : undefined;
    focusDesktopApp(scheme).catch((error) => {
      console.warn('[dsh-pet-desktop-helper] focus host failed:', error && error.message);
    });
  });

  /**
   * Захват кадра рабочего стола: Берите только тот экран, где находится питомец., Запрос миниатюр по физическим пикселям, Ответьте один раз JPEG base64. 
   * Нет потока, Нет размещения; После того, как сторона рендеринга получит его, тот же код бюджета будет использоваться в качестве загруженного изображения.. 
   */
  ipcMain.handle('pet:capture-screen', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    const size = {
      width: Math.max(1, Math.min(4096, Math.round(display.size.width * scale))),
      height: Math.max(1, Math.min(4096, Math.round(display.size.height * scale))),
    };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    // display_id — строка; Возврат к первому блоку, если соответствующий экран не может быть получен, Общее соотношение"После нажатия нет ответа"ОК 2
    const source = sources.find((item) => String(item.display_id) === String(display.id)) ?? sources[0];
    if (!source || source.thumbnail.isEmpty()) return null;
    const thumbnail = source.thumbnail;
    const { width, height } = thumbnail.getSize();
    const data = thumbnail.toJPEG(85).toString('base64');
    return { mediaType: 'image/jpeg', data, width, height, bytes: Math.floor((data.length * 3) / 4) };
  });
}

module.exports = { registerIpc };
