'use strict';
/**
 * Окно домашнего любимца на рабочем столе: Окно сборки, Зеркало, проникающее во все окно, Трансляция статуса питомца, Панель задач остается, Два насоса реального времени. 
 *
 * Таблица окон и несколько таблиц, индексированных окном, используются исключительно этим модулем. (`state` Давать только корни сборки и ipc Использовать, не является внешним интерфейсом). 
 * Жизненный цикл двух насосов соответствует окну: Начать сборку окон, `closed` Остановитесь и очистите дескриптор.——Насос неясен, Потому что в том же окне есть другие очистки. 
 * @module dsh-pet/runtime/electron-helper/main/windows
 */
const path = require('node:path');
const { pointerZone, decideWindowIgnore, leavesBody, computeLinuxInputRects } = require('../pointer-target.js');
const { applySkipTaskbar } = require('../x11-taskbar.js');
const { TOPMOST_WATCHDOG_ENABLED, TOPMOST_WATCHDOG_TICK_MS } = require('../topmost-watchdog.js');
const { TASKBAR_WATCHDOG_TICK_MS, shouldRunTaskbarWatchdog } = require('../taskbar-watchdog.js');

/** Интервал опроса курсора для нижнего канала (ms).  */
const POINTER_POLL_MS = 60;

/**
 * Возможность создания окон. 
 *
 * @param deps.BrowserWindow - Electron BrowserWindow Конструктор. 
 * @param deps.screen - Electron screen (Поэкранная геометрия Чистая функция). 
 * @param deps.buildDeskGeometry - desktop-geometry.js Валера 141 (Список экранов → Геометрия). 
 * @param deps.dpi - DPI/Возможности указателя (petScale и currentPointer). 
 * @param deps.linuxPointer - Linux X11 Поставщики указателей и форм ввода; Другие платформы null. 
 * @param deps.helperDir - runtime/electron-helper Значок (index.html, preload.js, Все значки внутри.). 
 * @param deps.isBridge - Будь то bridge Валера 104 (Конец рендеринга соответствующим образом переключает адрес протокола.). 
 * @param deps.openTarget - Назначение первого пункта меню (desktop вызвать приложение / standalone Страница локальных настроек / web сайт). 
 * @param deps.platform - Различия между поддонами и верхними платформами (tray-platform.js решение). 
 * @param deps.shouldReassertTopmost - Чистое суждение сторожевого пса. 
 * @param deps.topmostLevel - Верхний уровень, соответствующий платформе.. 
 * @param deps.taskbarWatchdogEnabled - Главный переключатель сторожевого таймера панели задач (main.js Нажмите DSH_PET_TASKBAR_WATCHDOG входящий). 
 */
function createWindows({
  BrowserWindow,
  screen,
  buildDeskGeometry,
  dpi,
  linuxPointer = null,
  helperDir,
  isBridge,
  openTarget,
  platform,
  shouldReassertTopmost,
  topmostLevel,
  taskbarWatchdogEnabled,
}) {
  /** Таблица окон: petId -> BrowserWindow */
  const windows = new Map();
  /** win.id -> Прямоугольник области содержимого последнего запроса ("x,y,w,h"): pet:set-bounds тест дедупликации */
  const lastRequestedBounds = new Map();
  /** win.id -> Прямоугольник области содержимого, последний раз назначенный окну (асинхронный setContentBounds Предыдущий фид еще не перечитан ShapeInput Мгновенное преобразование) */
  const winBounds = new Map();
  /** win.id -> Последнее вступление в силу X11 ShapeInput Прямоугольная подпись */
  const lastShapeKey = new Map();
  /** win.id -> Поля окна, сообщаемые стороной рендеринга `{ l, t }`: После того, как верхнее поле поднято в соответствии с пузырьком, поля больше не равны со всех четырех сторон., Зону попадания нельзя изменить по ширине */
  const winMargins = new Map();
  /** Зеркало текущего статуса проникновения каждого окна (Electron не имеет значения API): Все флипы setWindowIgnore */
  const windowIgnore = new Map();
  /** За окно«Отображение правильного ввода с помощью мыши»отметка, По завершению рендеринга pet:input-busy Отчет 2 */
  const inputBusy = new Map();
  /** Новое меню рендеринга/Локальный прямоугольник окна чата сообщается отдельно, Избегайте проглатывания щелчков по всему прозрачному полю окна в состоянии занятости. */
  const inputRegions = new Map();
  /** За окно«Курсор останавливается в области полей и не перемещается. Непрерывная продолжительность busy»Валера 142 (ms): Когда точка достигнута, проникновение принудительно возобновляется через нижний канал. */
  const offBodyMs = new Map();
  /** Раздел курсора для последней доли каждого окна: Идентификация«Только что покинул тело», Соответственно, на сторону рендеринга отправляется уведомление о закрытии плавающего приглашения. */
  const lastPointerZone = new Map();
  /** Столкновение между домашними животными broker Статус 2: petId -> { x, y, vx, vy, size, bottomPad } */
  const petStates = new Map();
  /** Приостановить работу нижнего насоса во время дыма.: Переворачивается по реальному курсору, будет мешать утверждениям Smoke на проходах на стороне рендеринга. */
  let pointerFallbackPaused = false;
  /** X Сервер не поддерживает SHAPE Установите значение true, если добавочный номер или соединение недоступны., Откат к встроенной логике проникновения */
  let linuxShapeDisabled = false;

  /** Максимальное количество мест столкновения за 16ms Трансляция один раз, Местоположение по-прежнему определяется IPC Немедленная отправка кадр за кадром.  */
  let petStateTimer = null;

  /** Транслировать текущий полный статус питомца во все окна. (Общий сайт для обнаружения столкновений).  */
  function broadcastPetStates() {
    if (petStateTimer !== null) {
      clearTimeout(petStateTimer);
      petStateTimer = null;
    }
    const states = {};
    for (const [pid, s] of petStates) {
      states[pid] = { x: s.x, y: s.y, vx: s.vx, vy: s.vy, size: s.size, bottomPad: s.bottomPad };
    }
    for (const win of windows.values()) {
      if (!win.isDestroyed()) win.webContents.send('pet:flight-states', states);
    }
  }

  /** запись 3/Обновление статуса питомца и трансляция.  */
  function updatePetState(petId, partial) {
    const prev = petStates.get(petId) || { x: 0, y: 0, vx: 0, vy: 0, size: 0, bottomPad: 0 };
    const next = Object.assign({}, prev, partial);
    if (petStates.has(petId) && Object.keys(next).every((key) => Object.is(next[key], prev[key]))) return;
    petStates.set(petId, next);
    // В одном окне нет объекта коллизии; Несколько окон объединяют обновления в течение одного и того же периода времени, Запланированный обратный вызов для чтения последнего статуса, Сохранить последний кадр окно. 
    if (windows.size < 2 || petStateTimer !== null) return;
    petStateTimer = setTimeout(broadcastPetStates, 16);
    petStateTimer.unref?.();
  }

  /** читать Linux/X11 Валера 143 XID; Нет 2 Linux или родной Wayland Маленький серийный номер (< 0x100000)Возврат 0.  */
  function readWindowXid(win) {
    if (process.platform !== 'linux' || !win || win.isDestroyed()) return 0;
    const handle = win.getNativeWindowHandle?.();
    if (!Buffer.isBuffer(handle) || handle.length < 4) return 0;
    const xid = handle.readUInt32LE(0);
    return xid >= 0x100000 ? xid : 0;
  }

  /** Linux/XWayland: Валера 39 X11 ShapeInput обрезано до«Хит-бокс онтологии + Контрольный прямоугольник»; reset Четкая подпись для следующего кадра 60ms Сохранять асинхронность Configure Сброс 2.  */
  function syncWindowShape(win, options = {}) {
    if (!win || win.isDestroyed()) return;
    if (options.bounds) winBounds.set(win.id, options.bounds);
    if (options.reset) lastShapeKey.delete(win.id);
    const xid = readWindowXid(win);
    if (!linuxPointer?.setInputShape || linuxShapeDisabled || !xid) return;
    const bounds = winBounds.get(win.id) || win.getContentBounds?.() || win.getBounds();
    const scale = Number((screen.getDisplayMatching?.(bounds) || screen.getPrimaryDisplay?.())?.scaleFactor) || 1;
    const [margins, input, busy] = [winMargins.get(win.id), inputRegions.get(win.id), !!inputBusy.get(win.id)];
    const rects = computeLinuxInputRects(bounds, { margins, input, scale, busy });
    if (rects.length === 0) return;
    const key = rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join(';');
    if (lastShapeKey.get(win.id) === key) return;
    if (!options.reset) lastShapeKey.set(win.id, key);
    void linuxPointer.setInputShape(xid, rects).then((ok) => {
      if (ok) return;
      lastShapeKey.delete(win.id);
      if (linuxShapeDisabled) return;
      linuxShapeDisabled = true;
      if (!win.isDestroyed()) setWindowIgnore(win, windowIgnore.get(win.id) !== false);
    });
  }

  /** Linux Выделенный: Повторение вверху после сопоставления окон и когда они не в фокусе, Не перемещайте глобальный сторожевой таймер, чтобы избежать прерывания работы Windows Полноэкранное приложение.  */
  function reassertLinuxTopmost(win) {
    if (process.platform !== 'linux' || pointerFallbackPaused || !win || win.isDestroyed() || !win.isVisible()) return;
    win.setAlwaysOnTop(true, topmostLevel(process.platform));
  }

  /** Переверните все окно, чтобы проникнуть к единственному выходу.: Статус и изображение всегда обновляются вместе (Зарезервировано на время проникновения forward).  */
  function setWindowIgnore(win, ignore) {
    windowIgnore.set(win.id, ignore);
    if (linuxPointer?.setInputShape && !linuxShapeDisabled && readWindowXid(win) > 0) {
      syncWindowShape(win);
      return;
    }
    win.setIgnoreMouseEvents(ignore, { forward: true });
  }

  /** Геометрия рабочего стола: Поэкранное рабочее пространство, Окружающий прямоугольник, Индекс главного экрана; Необходимо выполнить определение границы Объединение areas вместо 4 hull.  */
  function deskGeometry() {
    return buildDeskGeometry(screen.getAllDisplays(), screen.getPrimaryDisplay().id, process.platform);
  }

  /** Список домашних животных на рабочем столе ([{id,size,index}]): Сутра хоста DSH_PET_PETS Прозрачная передача; Пустой массив указывает на то, что окно явно не создано..  */
  function petsFromEnv() {
    try {
      const arr = JSON.parse(process.env.DSH_PET_PETS || '');
      if (Array.isArray(arr)) {
        return arr.map((pet, index) => ({
          id: String(pet?.id ?? `pet-${index}`),
          size: Number(pet?.size) > 0 ? Number(pet.size) : 462,
          index,
        }));
      }
    } catch {
      /* fallthrough */
    }
    return [{ id: 'main', size: 462, index: 0 }];
  }

  /** Начальный размер окна = Ограничивающая рамка для домашних животных + Запас расширения объемного звука; Первый кадр на стороне рендеринга будет точно покрыт в соответствии с реальной конфигурацией..  */
  function petWindowSize(size) {
    const height = (size * 9) / 16;
    const bottomPad = (size * (9 / 16) * (360 - 330)) / 360;
    const m = Math.round(size * 0.5);
    return { width: Math.round(size) + m * 2, height: Math.round(height + bottomPad) + m * 2 };
  }

  /** Единичное повторение Путь асинхронной перестройки (Идемпотент): show доступен сторожевому таймеру. Повторение.  */
  function reassertTaskbar(win) {
    if (!win || win.isDestroyed()) return;
    win.setSkipTaskbar(true);
  }

  /**
   * Linux Валера 144: Electron Валера skipTaskbar в Linux не вступает в силу, Изменения к работе X11 EWMH. 
   * `dsh web` Поднято helper Без DISPLAY Переменные среды (electron Также подключается по умолчанию :0), 
   * Итак, здесь мы смотрим только на платформу, автор x11-taskbar Решите, где подключиться; Без звука в случае сбоя——Отсутствие значка на панели задач не должно влиять на самого питомца на рабочем столе.. 
   */
  function reassertTaskbarX11(win) {
    if (!win || win.isDestroyed()) return;
    try {
      const xid = win.getNativeWindowHandle().readUInt32LE(0);
      void applySkipTaskbar({ xid });
    } catch {
      /* Невозможно получить собственный дескриптор: вырождается в 2«На панели задач есть значок Старое поведение»Валера 145 */
    }
  }

  /**
   * Удалить окно с панели задач: show После 2 Shell перестроит кнопку асинхронно, Подписаться один раз Второй вызов 0ms засчитывается.. 
   * Linux Такой реконструкции нет, и 2 skipTaskbar Неверно 2, Вся ветка передана X11 модуль; Но Electron 45 из
   * show/ready-to-show раньше, чем X11 Реальное отображение окон, Сопоставление вперед EWMH Сообщение будет KWin в map переопределить, 
   * Итак, после первого раза 0ms (Откажись от текущего tick)и 100ms (Подождите, пока оконный менеджер возьмет на себя управление.)Макияж по одному разу. 
   */
  function keepOffTaskbar(win) {
    if (process.platform === 'linux') {
      reassertTaskbarX11(win);
      setTimeout(() => reassertTaskbarX11(win), 0);
      setTimeout(() => reassertTaskbarX11(win), 100);
      return;
    }
    reassertTaskbar(win);
    setTimeout(() => reassertTaskbar(win), 0);
  }

  /** Дескриптор сторожевого таймера; null означает не запущено.  */
  let taskbarWatchdogTimer = null;

  /** Запустить сторожевой таймер панели задач: Валера 120 Windows и главный выключатель включен; Повторные звонки не имеют побочных эффектов.  */
  function startTaskbarWatchdog() {
    if (taskbarWatchdogTimer || !shouldRunTaskbarWatchdog(process.platform, taskbarWatchdogEnabled)) return;
    taskbarWatchdogTimer = setInterval(() => {
      for (const win of windows.values()) reassertTaskbar(win);
    }, TASKBAR_WATCHDOG_TICK_MS);
    taskbarWatchdogTimer.unref?.();
  }

  /** Остановить сторожевой таймер: Вызывается перед завершением процесса, Избегайте перетаскивания таймера и выхода из него.  */
  function stopTaskbarWatchdog() {
    if (!taskbarWatchdogTimer) return;
    clearInterval(taskbarWatchdogTimer);
    taskbarWatchdogTimer = null;
  }

  /** Карманный проникающий насос: Только обычная флип-ссылка forward Крючок для мыши, Это в Windows может потерпеть неудачу молча.  */
  function startPointerFallback(win) {
    const pointerTimer = setInterval(() => {
      if (pointerFallbackPaused || win.isDestroyed()) return;
      const bounds = win.getBounds();
      if (bounds.width < 8 || bounds.height < 8) return; // Размер еще не определен (Прежде чем сообщить о первом кадре)
      if (!lastShapeKey.has(win.id)) syncWindowShape(win);
      const ignoring = windowIgnore.get(win.id) !== false;
      const busy = inputBusy.get(win.id) === true;
      const point = dpi.currentPointer();
      const margin = winMargins.get(win.id);
      const zone = pointerZone(bounds, point, margin);
      // Запрос только на стороне рендеринга mousemove Свернуть 3; Когда домашнее животное уходит само по себе или окно подхватывается другим окном, нет mousemove, 
      // Перевыпустить уведомление из этого бита. busy (Перетащите/Меню/Всплывающее окно)Подсказка о периоде не должна отображаться, Не отправлено, Чтобы избежать случайного закрытия в тот момент, когда вы отпускаете. 
      const prevZone = lastPointerZone.get(win.id);
      lastPointerZone.set(win.id, zone);
      if (!busy && leavesBody(prevZone, zone)) win.webContents.send('pet:pointer-left');
      const nextMs = !busy && zone === 'margin' ? (offBodyMs.get(win.id) ?? 0) + POINTER_POLL_MS : 0;
      offBodyMs.set(win.id, nextMs);
      const next = decideWindowIgnore(bounds, point, ignoring, busy, nextMs, inputRegions.get(win.id), margin);
      if (next !== ignoring) setWindowIgnore(win, next);
    }, POINTER_POLL_MS);
    return () => clearInterval(pointerTimer);
  }

  /** Закрепленный сторожевой таймер: WS_EX_TOPMOST все еще там-, Повторно установить низкую частоту (Увидимся у главного выключателя TOPMOST_WATCHDOG_ENABLED).  */
  function startTopmostWatchdog(win) {
    let lastTopmostAssertMs = Date.now();
    const topmostTimer = setInterval(() => {
      const nowMs = Date.now();
      const due = shouldReassertTopmost(
        {
          nowMs,
          lastAssertMs: lastTopmostAssertMs,
          destroyed: win.isDestroyed(),
          visible: win.isVisible(),
          paused: pointerFallbackPaused,
        },
        TOPMOST_WATCHDOG_ENABLED,
      );
      if (!due) return;
      lastTopmostAssertMs = nowMs;
      win.setAlwaysOnTop(true, topmostLevel(process.platform));
    }, TOPMOST_WATCHDOG_TICK_MS);
    return () => clearInterval(topmostTimer);
  }

  /** Исправлены параметры при построении окна (Прозрачное верхнее окно согласовано со стороной рендеринга).  */
  function windowOptions(size, area) {
    return {
      ...size,
      x: area.x, // Начальный верхний левый угол; renderer Первый кадр настроен в соответствии с углом/Коррекция позиции
      y: area.y,
      show: false,
      useContentSize: true,
      // macOS По умолчанию отображаемое окно будет y Прикрепить к нижнему краю строки меню.; Поле прозрачности локального холста должно позволять ему выходить за пределы экрана.
      enableLargerThanScreen: true,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      // Кнопка на панели задач по-прежнему всплывает, если (Перестроение после пробуждения.), Хотя бы покажите значок питомца вместо Electron Карта атомов по умолчанию
      icon: path.join(helperDir, '..', '..', 'assets', 'logo.png'),
      resizable: false,
      hasShadow: false,
      // Фокусируемый: Диалоговое окно ввода/Для ввода меню требуется фокус; Для отображения showInactive(), Не прерывайте работу других приложений
      focusable: true,
      webPreferences: {
        preload: path.join(helperDir, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        paintWhenInitiallyHidden: false,
        spellcheck: false,
      },
    };
  }

  /** Один питомец, одно окно; Вернуться в окно, Здесь установлены насос и очиститель..  */
  function createPetWindow(pet, geo, scale) {
    const win = new BrowserWindow(windowOptions(petWindowSize(pet.size * scale), geo.hull));
    win.setAlwaysOnTop(true, topmostLevel(process.platform));
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Закрытые окна приостанавливают рендеринг по умолчанию, ведет себя как«исчезают»; Отключите фоновое регулирование и дайте ему продолжить рендеринг
    win.webContents.setBackgroundThrottling(false);
    // Блокировать 2 Electron Меню по умолчанию, вызываемое правой кнопкой мыши: Меню, вызываемое правой кнопкой мыши, является унифицированным и автоматически рисуется стороной рендеринга., Непревзойденное меню
    win.webContents.on('context-menu', (event) => event.preventDefault());
    // Масштабирование и рендеринг на уровне страницы окно CONFIG.scale Гомология; show:false Валера 146 zoomFactor не вступает в силу 2, необходимо установить после загрузки
    win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(scale));
    setWindowIgnore(win, true);
    const resyncShape = () => syncWindowShape(win, { reset: true });
    const resyncAndTopmost = () => {
      resyncShape();
      reassertLinuxTopmost(win);
    };
    win.on('show', () => {
      keepOffTaskbar(win);
      resyncAndTopmost();
    });
    win.on('blur', resyncAndTopmost);
    win.on('restore', resyncAndTopmost);
    if (readWindowXid(win) > 0) {
      win.on('move', resyncShape);
      win.on('resize', resyncShape);
      win.on('focus', resyncShape);
    }
    win.once('ready-to-show', () => {
      keepOffTaskbar(win);
      win.showInactive();
    });
    // Полное отображение: paintWhenInitiallyHidden:false может не создать первый кадр, ready-to-show Никогда не запускать
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isVisible()) win.showInactive();
      }, 400);
    });
    const stopPointerFallback = startPointerFallback(win);
    const stopTopmostWatchdog = startTopmostWatchdog(win);
    win.on('closed', () => {
      stopPointerFallback();
      stopTopmostWatchdog();
      windows.delete(pet.id);
      petStates.delete(pet.id);
      broadcastPetStates();
      lastRequestedBounds.delete(win.id);
      winBounds.delete(win.id);
      lastShapeKey.delete(win.id);
      winMargins.delete(win.id);
      windowIgnore.delete(win.id);
      inputBusy.delete(win.id);
      inputRegions.delete(win.id);
      offBodyMs.delete(win.id);
      lastPointerZone.delete(win.id);
    });
    win.loadFile(path.join(helperDir, 'index.html'), { query: windowQuery(pet, geo, scale) }).catch((error) => {
      console.error(`[dsh-pet-desktop-helper] page load failed (${pet.id}):`, error);
      win.destroy();
    });
    return win;
  }

  /** Все параметры, необходимые для первого кадра стороны рендеринга: Поэкранное внедрение геометрии, Изменения во время выполнения pet:displays нажать.  */
  function windowQuery(pet, geo, scale) {
    return {
      configUrl: process.env.DSH_PET_CONFIG_URL || 'http://127.0.0.1:3080/dsh-pet-7340/config',
      bridge: isBridge ? '1' : '0',
      openTarget,
      scale: String(scale),
      petIndex: String(pet.index),
      workAreaW: String(geo.hull.width),
      workAreaH: String(geo.hull.height),
      workAreaX: String(geo.hull.x),
      workAreaY: String(geo.hull.y),
      areas: JSON.stringify(geo.areas),
      workAreas: JSON.stringify(geo.workAreas),
      topInsetRatio: String(geo.topInsetRatio),
      panels: JSON.stringify(geo.panels),
      primaryIndex: String(geo.primaryIndex),
      // Вертикальный шов между соседними экранами с разным масштабированием (Координаты экрана): Сторона рендеринга закрывает поле, обращенное к шву., Избегайте оконных швов
      // приводит к macOS/Windows Последовательное переворот Оконный менеджер backing scale (Телепорт во все окно, issue #403)
      scaleSeams: JSON.stringify(geo.scaleSeams || []),
      // X11 прикрепляет обычное окно к рабочей области., Окно не достигает экрана; Windows / macOS Нет такого ограничения. 
      // На основании этого сторона рендеринга решает, следует ли конвертировать обрезанную величину в смещение тела внутри окна. (См. fitWindow). 
      isWindowClampedToWorkArea: process.platform === 'linux' ? '1' : '0',
    };
  }

  /** Нажмите DSH_PET_PETS Создать все окна.  */
  function createPetWindows() {
    const geo = deskGeometry();
    const scale = dpi.petScale();
    for (const pet of petsFromEnv()) windows.set(pet.id, createPetWindow(pet, geo, scale));
    startTaskbarWatchdog();
  }

  /**
   * Закрыть все текущие окна питомцев.. 
   *
   * Старое окно останется на рабочем столе, если его предварительно не закрыть (Map перезаписываются только ссылки). Отрегулируйте его в обоих режимах: Изменение отображения режима приложения
   * Перестроить один раз, когда позиция, Самопроверка масштабирования главного экрана обнаружила, что кэш также был перестроен по истечении срока его действия.. 
   */
  function closeAllPetWindows() {
    for (const win of windows.values()) {
      try {
        win.destroy();
      } catch (e) {
        console.error('[dsh-pet-desktop-helper] window destroy failed:', String(e && e.message ? e.message : e));
      }
    }
    windows.clear();
    petStates.clear();
    if (petStateTimer !== null) {
      clearTimeout(petStateTimer);
      petStateTimer = null;
    }
  }

  return {
    state: { windows, lastRequestedBounds, winMargins, windowIgnore, inputBusy, inputRegions, offBodyMs, petStates },
    create: createPetWindows,
    closeAll: closeAllPetWindows,
    geometry: deskGeometry,
    setWindowIgnore,
    syncWindowShape,
    updatePetState,
    broadcastPetStates,
    keepOffTaskbar,
    stopTaskbarWatchdog,
    setPointerFallbackPaused: (paused) => {
      pointerFallbackPaused = paused;
    },
  };
}

module.exports = { createWindows };
