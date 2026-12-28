'use strict';
/**
 * системный трей: Переключатель отображения режима рабочего стола, Место хранения конфигурации, «Автоматический запуск при загрузке»и«Выход»Вход. 
 *
 * Трей — единственная запись в режиме рабочего стола, которая не заходит в браузер.——Определенный питомец изменен на web/none Заднее окно исчезает вместе с контекстным меню., 
 * Только поддон может его разрезать. Меню статично: Переключатель display Хост перезапустит процесс после, Новый процесс перестроен с новой конфигурацией. 
 * Местоположение конфигурации доступно только в автономном режиме. Плагины в: DSH не установлены DSH_PET_LOCAL_DATA_DIR, Поэтому этот элемент не отображается. 
 * @module dsh-pet/runtime/electron-helper/main/tray
 */

const path = require('node:path');
const fs = require('node:fs');
const autostart = require('./autostart.js');

/**
 * Возможность изготовления поддонов. 
 *
 * @param deps.app - Electron app (Выход). 
 * @param deps.Tray - Electron Tray Конструктор. 
 * @param deps.Menu - Electron Menu (Шаблон → Меню). 
 * @param deps.nativeImage - Electron nativeImage (Валера 63). 
 * @param deps.hostRequest - Общайтесь с хостом (Чтение конфигурации, Изменить 2 display, Запрос на выход). 
 * @param deps.callbackUrl - bridge адрес обратного вызова (Прежде чем строить поддон, подождите, пока он будет готов.). 
 * @param deps.isBridge - Использует ли хост bridge режим поднятия Хост в режиме. 
 * @param deps.appMode - Совпадает ли это с режимом приложения процесса. 
 * @param deps.petRoute - Префикс маршрутизации домашних животных. 
 * @param deps.platform - Различия в платформах поддонов Результат решения (tray-platform.js Абсолютный каталог). 
 * @param deps.helperDir - runtime/electron-helper Значок (в пакете assets/ Далее 2). 
 */
function createTray({
  app,
  Tray,
  Menu,
  nativeImage,
  hostRequest,
  callbackUrl,
  isBridge,
  appMode,
  petRoute,
  platform,
  helperDir,
}) {
  const isDesktopDisplay = (display) => display === 'desktop' || display === 'both';

  /** перевернуть«Бит рабочего стола»: both↔web, desktop↔none——Бит браузера остается неизменным, Поэтому новые односторонние двери производиться не будут. */
  const toggleDisplay = (display) =>
    display === 'both' ? 'web' : display === 'web' ? 'both' : display === 'desktop' ? 'none' : 'desktop';

  let tray = null;

  // Локальный каталог данных рассчитывается хостом в соответствии с корнем программы и передается через переменные среды.; Нет описания, что текущая форма не обеспечивает переключение Плагины в (DSH Валера 138). 
  const localDataDir = process.env.DSH_PET_LOCAL_DATA_DIR || '';
  // Наличие флага означает, что локальная конфигурация включена.; У переключателя нет второго состояния. 
  const dataLocationMarker = localDataDir ? path.join(localDataDir, '.enabled') : '';

  /**
   * Местоположение конфигурации переключателя: Добавлять и удалять только маркеры, Данные не перемещаются. 
   *
   * Тот же набор взаимодействий с переключателем отображения питомцев на столе.——После записи конфигурации она вступит в силу после перезапуска процесса., Никаких дополнительных всплывающих окон, отвлекающих пользователей. 
   * Тот же режим приложения процесса может быть повторно открыт сам по себе Режим; bridge подтягивается хостом, Не авторизован для перезапуска хоста, Остается только ждать следующего запуска. 
   */
  async function toggleDataLocation() {
    if (!dataLocationMarker) return;
    const enabling = !fs.existsSync(dataLocationMarker);
    try {
      if (enabling) {
        fs.mkdirSync(localDataDir, { recursive: true });
        fs.writeFileSync(dataLocationMarker, '', 'utf8');
      } else {
        fs.rmSync(dataLocationMarker, { force: true });
      }
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] data location switch failed:', String(e && e.message ? e.message : e));
      return;
    }
    if (appMode) {
      app.relaunch();
      app.exit(0);
      return;
    }
    await refreshTray();
  }

  /** Напишите ответ домашнему животному display: Хост перезапустит процесс после записи конфигурации., Ответ может никогда не прийти (То же, что и sprite.js Валера setPetDisplay) */
  function traySetPetDisplay(id, display) {
    hostRequest('POST', petRoute + '/pet-display', JSON.stringify({ id, display })).catch((e) => {
      console.error('[dsh-pet-desktop-helper] tray pet-display failed:', String(e && e.message ? e.message : e));
    });
  }

  /** значок в трее: Внутри сумки logo уменьшиться до 16×16 (macOS Изображение шаблона запроса, В противном случае он не будет виден под темной строкой меню.) */
  function trayIcon() {
    const file = path.join(helperDir, '..', '..', 'assets', 'logo.png');
    let img = nativeImage.createFromPath(file);
    if (img.isEmpty()) {
      // Значок невозможно прочитать = Лоток не виден, но логика меню все еще работает, Самый сложный метод проверки: Необходимо оставлять журналы, которые можно найти
      console.error('[dsh-pet-desktop-helper] tray icon missing or unreadable: ' + file);
      return img;
    }
    img = img.resize({ width: 16, height: 16 });
    if (platform.templateImage) img.setTemplateImage(true);
    return img;
  }

  /**
   * Поддон«Выход»Должно ли появиться-. 
   *
   * Автономное приложение или руководство start-desktop Потоки сами по себе могут app.quit(); isBridge Следующий процесс запускается хостом, 
   * Если вы выйдете из членства, это будет расценено как сбой. Нажмите escape, чтобы перезапустить., Сначала необходимо спросить у хостера (GET /quit Валера canQuit). 
   * @returns Когда вы можете выйти самостоятельно, это true; Ошибка обнаружения обрабатывается как не поддерживаемая. Поэтому пункт меню, не отображается. 
   */
  async function canQuitSelf() {
    if (appMode || !isBridge) return true;
    try {
      return JSON.parse((await hostRequest('GET', petRoute + '/quit')).body || '{}').canQuit === true;
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] quit capability probe failed:', String(e && e.message ? e.message : e));
      return false;
    }
  }

  // Linux Нет 4 Electron Реализация элемента входа в систему, Со времен Цилу XDG autostart Каталог .desktop внутри; 
  // Остальные платформы по-прежнему используют элементы системного входа.. Оба показания распознают только текущее состояние системы., Не сохранять копию состояния переключателя. 
  const usesAutostartFile = process.platform === 'linux';

  /** Прочитать статус автозапуска в системе: Система — единственный источник истины, Не сохранять файл конфигурации.  */
  function isAutostartOn() {
    if (usesAutostartFile) return autostart.isEnabled();
    try {
      return app.getLoginItemSettings().openAtLogin === true;
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] read login item failed:', String(e && e.message ? e.message : e));
      return false;
    }
  }

  /**
   * Перевернуть и перестроить меню после запуска. 
   *
   * Успех или неудача определяется обратным чтением системы.: При ошибке записи в меню отображается исходное значение., Не притворяйся открытым. 
   */
  async function toggleAutostart() {
    if (usesAutostartFile) {
      try {
        autostart.setEnabled(!isAutostartOn());
      } catch (e) {
        console.error('[dsh-pet-desktop-helper] write autostart entry failed:', String(e && e.message ? e.message : e));
      }
      await refreshTray();
      return;
    }
    try {
      app.setLoginItemSettings({ openAtLogin: !isAutostartOn() });
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] set login item failed:', String(e && e.message ? e.message : e));
    }
    await refreshTray();
  }

  /**
   * Собрать меню поддона в соответствии с текущей конфигурацией; Возврат null означает, что в это время не должно быть поддонов (выключить / В конфигурации нет питомца). 
   *
   * Независимая функция предназначена для реконструкции шаблона приложения.: Поменяй это там display Только окно перестройки, Не перезапускать процесс, 
   * Статус «Проверено» необходимо обновить, перечитав здесь., В противном случае меню и конфигурация не будут совпадать.. 
   */
  async function buildMenu() {
    const resp = await hostRequest('GET', petRoute + '/config');
    const merged = JSON.parse(resp.body || '{}');
    // Переключатель лотка (main запись 2 trayEnabled): Только явные false Не создавайте это, Сохраните сборку, если она отсутствует или повреждена., 
    // Предотвратить автоматическое исчезновение старой конфигурации или неправильного значения из лотка.. со следующим pets Взято из той же готовой конфигурации продукта.. 
    if (merged && merged.main && merged.main.trayEnabled === false) return null;
    // Форма готового полимера { <запись>: <Весь документ конфигурации> }: Ключ верхнего уровня не является домашним животным, Домашние животные в каждой записи pets в массиве
    //  (Тот же контракт, что и у стороны рендеринга). Только поддон id/name/display, Так что не засоряйте поля начального уровня. 
    const pets = Object.values(merged)
      .flatMap((conf) => (conf && Array.isArray(conf.pets) ? conf.pets : []))
      .map((pet) => ({
        id: String((pet && pet.id) || ''),
        name: String((pet && pet.name) || '').trim(), // host Гарантировано name Резервный вариант при отсутствии id
        display: String((pet && pet.display) || ''),
      }))
      .filter((pet) => pet.id);
    if (!pets.length) return null; // В конфигурации нет домашних животных: Нет объектов для переключения, Не стройте поддоны
    const canQuit = await canQuitSelf();
    // Только для автономных приложений: bridge Далее 2 helper Поддернуто хостом, Если вы встанете сами, проверка на выживание приведёт вас к смертной казни.. 
    // Все три платформы имеют свои собственные методы реализации.: win/mac Использовать элементы входа в систему, Linux Использовать XDG autostart запись. 
    const canAutostart =
      appMode &&
      !isBridge &&
      (process.platform === 'linux' || process.platform === 'win32' || process.platform === 'darwin');
    const quitApp = () => {
      if (!isBridge || appMode) {
        app.quit();
        return;
      }
      // Предоставьте возможность хосту выключиться: Сначала процесс остановится, а затем завершится, Так что результата этого запроса ждать не нужно
      hostRequest('POST', petRoute + '/quit').catch((e) => {
        console.error('[dsh-pet-desktop-helper] tray quit failed:', String(e && e.message ? e.message : e));
      });
    };
    // Проверка домашних животных«Где появляется каждый питомец-», Самозапуск и выход — действия на уровне приложения.: Разделите две категории разделительной линией., 
    // Чтобы избежать«Автоматический запуск при загрузке»Похоже на атрибут домашнего животного. 
    const appItems = [
      ...(dataLocationMarker
        ? [
            {
              label: 'Локальная конфигурация',
              type: 'checkbox',
              checked: fs.existsSync(dataLocationMarker),
              click: () => void toggleDataLocation(),
            },
          ]
        : []),
      ...(canAutostart
        ? [
            {
              label: 'Автоматический запуск при загрузке',
              type: 'checkbox',
              checked: isAutostartOn(),
              click: () => void toggleAutostart(),
            },
          ]
        : []),
      ...(canQuit ? [{ label: 'Выход', click: quitApp }] : []),
    ];
    return Menu.buildFromTemplate([
      ...pets.map((pet) => ({
        label: pet.name || pet.id,
        type: 'checkbox',
        checked: isDesktopDisplay(pet.display),
        click: () => traySetPetDisplay(pet.id, toggleDisplay(pet.display)),
      })),
      ...(appItems.length ? [{ type: 'separator' }, ...appItems] : []),
    ]);
  }

  /**
   * Сборка поддона: Перечислите всех домашних животных в конфигурации. 2 (В том числе display для Возвращается, когда web/none Валера——Сейчас они пусты, Вы можете отправить его обратно одним щелчком мыши., 
   * Это приращение лотка относительно контекстного меню питомца.). крючок = Текущий Тело ответа display В том числе desktop/both. 
   */
  async function startTray() {
    try {
      // Строка запроса должна содержать обратный вызов URL, пока порт startBridgeCallback Валера listen Имеет значение только в обратном вызове (Подождите максимум 2s)
      for (let i = 0; isBridge && !callbackUrl() && i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const menu = await buildMenu();
      if (menu === null) return;
      tray = new Tray(trayIcon());
      tray.setToolTip('dsh-pet Домашние животные на рабочем столе');
      tray.setContextMenu(menu);
      // Windows вкл. setContextMenu Берет на себя только щелчок правой кнопкой мыши, Щелчок левой кнопкой мыши по умолчанию ничего не делает. (macOS Наоборот: Всплывающее меню, вызываемое левой кнопкой мыши)
      if (platform.leftClickPopsMenu) tray.on('click', () => tray.popUpContextMenu());
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] tray init failed:', String(e && e.message ? e.message : e));
    }
  }

  /** Перечитать конфигурацию и обновить галочки меню.; Ничего не делайте, если поддоны не построены. (Вызывается после применения режима для перестроения окна).  */
  async function refreshTray() {
    if (!tray) return;
    try {
      const menu = await buildMenu();
      if (menu !== null) tray.setContextMenu(menu);
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] tray refresh failed:', String(e && e.message ? e.message : e));
    }
  }

  return {
    start: startTray,
    refresh: refreshTray,
    exists: () => tray !== null,
    destroy() {
      if (!tray) return;
      try {
        tray.destroy();
      } catch (e) {
        console.error('[dsh-pet-desktop-helper] tray destroy failed:', String(e && e.message ? e.message : e));
      }
      tray = null;
    },
  };
}

module.exports = { createTray };
