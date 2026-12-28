/**
 * dsh-pet Рабочий стол Helper Основной процесс: У каждого питомца на рабочем столе есть прозрачное верхнее окно., Окно перемещается в соответствии с ограничивающей рамкой, о которой сообщает сторона рендеринга., В процессе
 * Также отвечает за поддоны, bridge Пересылка данных и определение выживаемости хоста; не несет ответственности за рендеринг и определение попаданий. (renderer.js / sprite.js). 
 * Локальное окно должно быть небольшим: Windows DWM Для черного экрана видео требуется одновременное выполнение четырех условий.——Прозрачный верх, Проникновение без клика, Сосредоточенный и сосредоточенный, 
 * Полностью закрыть окно видео; Этот процесс позволяет получить первые три элемента, Маленькое окно практически невозможно выполнить четвертый пункт, По умолчанию щелкаем по всему окну.. 
 * Полагайтесь на переменные среды, введенные хостом и модулем чистого суждения в одном и том же каталоге.. 
 * @module dsh-pet/runtime/electron-helper/main
 */
let electronApi;
// было режим«чистый Node Валера 104»Поднимитесь (Прозрачная передача хоста ELECTRON_RUN_AS_NODE)встроенный 2 electron Модуль не зарегистрируется: 
// Скажите что-нибудь, что поможет определить причину, а затем выйдите., Не оставайся просто так MODULE_NOT_FOUND. 
try {
  electronApi = require('electron');
} catch (error) {
  process.stderr.write(
    '[dsh-pet helper] Не удалось запустить: Этот процесс был«чистый Node Валера 104»Поднимитесь (ELECTRON_RUN_AS_NODE=' +
      JSON.stringify(process.env.ELECTRON_RUN_AS_NODE ?? null) +
      '). Переменная должна находиться в Удалить перед spawn Валера 105 (См. src/host/helper-process.ts Валера helperSpawnEnv), ' +
      'Удаление во время выполнения недействительно., Установлена пустая строка Electron Прямой 2 abort. Исходная ошибка: ' +
      (error instanceof Error ? error.message.split('\n')[0] : String(error)) +
      '\n',
  );
  process.exit(3);
}
const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  protocol,
  Tray,
  Menu,
  nativeImage,
  powerMonitor,
  systemPreferences,
} = electronApi;
// AppKit Асинхронно восстанавливает старые границы окна при перемещении между экранами с разным масштабом., и покадрово setContentBounds Захватить позицию (issue #403). 
// Необходимо зарегистрироваться перед первым созданием окна; registerDefaults Влияет только на этот процесс, Не сохранять пользовательские или системные настройки. 
if (process.platform === 'darwin') {
  systemPreferences.registerDefaults({ NSScreenLayoutAdjustOnWindowMove: false });
}
const path = require('node:path');
const fsPromises = require('node:fs/promises');
// Нажмите, чтобы проникнуть в чистое суждение нижнего канала (не зависит от Electron Валера forward Крючок для мыши; См. заголовок файла.)
// Linux Выделенный: X11 Запрос указателя в реальном времени. Окно проникновения не может получать события мыши, Chromium Валера screen.getCursorScreenPoint()
// в X11 зависнет на старых координатах, Вы должны спрашивать напрямую при опросе X server (См. x11-pointer.js). 
const { createLinuxPointer } = require('./x11-pointer.js');
// Закрепленный сторожевой таймер: WS_EX_TOPMOST Просто стиль, Это не значит, что окно действительно сверху (См. topmost-watchdog.js Голова 2)
const {
  TOPMOST_WATCHDOG_TICK_MS,
  TOPMOST_WATCHDOG_ENABLED,
  shouldReassertTopmost,
  topmostLevel,
} = require('./topmost-watchdog.js');
// Сторожевой таймер панели задач: Windows вкл. skipTaskbar Всего один раз DeleteTab, shell Кнопки снова появляются после перестройки панели задач. (См. taskbar-watchdog.js)
const { taskbarWatchdogEnabledFromEnv } = require('./taskbar-watchdog.js');
// Определение выживаемости хоста: Хост выходит → Труба отключена → Уединитесь, Никогда не всплывает, Зомби не осталось
const { HOST_POLL_MS, hostIsGone, isBrokenPipeError, parseHostPid } = require('./host-liveness.js');
// Глобальный DPI Чистое определение и преобразование линеаризации (Исключения платформы см. в заголовке файла.)
// Различия платформ для поддонов (Изображение шаблона / Будет ли левая кнопка автоматически вызывать меню / Dock): Правила живут в модулях, main.js Только проводное соединение
const { trayPlatform } = require('./tray-platform.js');
const { buildDeskGeometry } = require('./desktop-geometry.js');
const { runSmokeCheck } = require('./main/smoke.js');
const { createDpi } = require('./main/dpi.js');
const { createBridge } = require('./main/bridge.js');
const { createTray } = require('./main/tray.js');
const { createWindows } = require('./main/windows.js');
const { registerIpc } = require('./main/ipc.js');
const { createDisplaySync } = require('./main/displays.js');
const { dshHomeDir, resolveUserDataDir } = require('./main/user-data.js');

/** Linux Поставщик указателей: Только в 2 Linux Создать; При сбое запроса get() Возврат null (Резервный вариант вызывающего абонента Electron родной API) */
const linuxPointer = process.platform === 'linux' ? createLinuxPointer() : null;

// Разрешить прямое воспроизведение без жестов пользователя (Анимация баланса и т. д.)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Явное именование: Helper был `electron.exe <main.js>` Невозможно получить доступ при прямом подключении app имя, вернется к "Electron", 
// userData затем упал до %APPDATA%\Electron Этот общедоступный каталог, DPI Кэш против. Chromium profile Буду тусоваться с другими. 
// Надо спешить к любому getPath('userData') ранее установлено; Имя должно совпадать src/host/storage-paths.ts Валера DESKTOP_APP_NAME
// Дословное соглашение (Проверьте прямое чтение этого файла для сравнения, Если имя не синхронизировано, оно будет красным.). 
// Режим приложения (Этот документ src/app/main.ts Тот же процесс require): У пользователя, запущенного двойным щелчком мыши, нет терминала., Поддон должен иметь«Выход»; 
// Руководство start-desktop Тот же поток, BRIDGE хост решает, выходить ли из режима (См. startTray Валера quitApp). 
const APP_MODE = process.env.DSH_PET_APP_MODE === '1';
// Используется только приложениями в одном процессе для своих собственных запросов., никогда не появляется в адресах или журналах рендеринга.. 
const APP_TOKEN = APP_MODE ? process.env.DSH_PET_APP_TOKEN : undefined;
// Токен выхода, внедренный хостом: Проверка POST /quit заголовок запроса, Только хост может попросить этот процесс корректно завершить работу (Удалить значок в трее). 
const CALLBACK_TOKEN = process.env.DSH_PET_CALLBACK_TOKEN;
app.setName('dsh-pet-electron-helper');
// Windows Группировка панели задач: Не установлено 2 AppUserModelID Когда окно возвращается в electron.exe под именем, Неожиданно появляется кнопка на панели задач
// Electron Значок по умолчанию. должен быть в ready перед звонком; Автономное приложение или DSH Внутри helper Используйте разные ID, Избегайте объединения в группы. 
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_MODE ? 'com.dsh.pet.app' : 'com.dsh.pet.helper');
}
// Режим приложения меняет только каталог данных, Не менять название приложения: разделяют то же самое 2 userData Когда двое Chromium Процесс захватит ту же копию profile пинают друг друга. 
if (APP_MODE) app.setPath('userData', path.join(app.getPath('appData'), 'dsh-pet'));

/** DPI Обнаружение режима подпроцесса: Не создавать окно, Только главный экран scaleFactor попадание 2 stdout Просто выйдите (См. probePrimaryScale) */
const DPI_PROBE = process.env.DSH_PET_DPI_PROBE === '1';
/** Выходные флаги для проверки процессов (Родительский процесс получает значение в соответствии с ним) */
const DPI_MARK = 'dsh-pet-primary-scale:';
// Хост выжил: После выхода хоста Прочитанный конец stdout/stderr исчезает вместе, helper В следующий раз, когда я напишу (Минимум одно сообщение в секунду /state Опрос)
// Получить 3 EPIPE; Необработанные ошибки потока становятся неперехваченными исключениями., И Electron только выскакивает окно, Не выходить——Это настольный питомец.
// застрял, Процесс отказывается завершать работу.. Две дороги необходимы.: ① Защита трубы, Любая ошибка записи не должна становиться исключением., Выход при отключении (Только в
// Срабатывает, когда верхний уровень действительно записан); ② Обнаружение хоста, Каждые HOST_POLL_MS Использовать kill(pid, 0) Спроси один раз, ESRCH Немедленно отступить. (Сторона рендеринга
// Одиночная запись не произойдет, если он выйдет из строя или вообще не встанет., Только оно может сходиться). Обе дороги проходят только через exitForDeadHost(), и возвращаемся только один раз. 
let hostGone = false;
/** Единственный способ уничтожить значок в трее; До создания трея это была пустая функция (Ограждение трубы может вызвать выход до того, как лоток будет готов.).  */
let destroyTrayIcon = () => {};
/** Хост пропал → Немедленно выйти. Здесь больше нельзя вести журнал: Труба сломана, Письмо снова совершит ту же ошибку..  */
function exitForDeadHost() {
  if (hostGone) return;
  hostGone = true;
  // app.exit() Пропустить before-quit: Не удаляйте значок явно здесь, В области уведомлений будет один«Он исчезает при наведении на него курсора мыши. Призрак»Валера 106
  destroyTrayIcon();
  app.exit(0); // Исчезновение хоста"Обстоятельства требуют от меня отказа", Не разрушаться само по себе, Код выхода 0
}

// ① Перед записью необходимо установить защитные устройства для труб. (probePrimaryScale Неисправность приведет к stderr напиши)
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (isBrokenPipeError(error)) exitForDeadHost();
    // Другие ошибки потока также проглатываются. По умолчанию обработка: Electron заключается в появлении модального окна., Не стоит менять настольного питомца на рамку
  });
}

// Токен ограниченного доступа Симохара userData может быть недоступен для записи: Chromium Валера profile Инициализация зависает., whenReady Никогда 3 resolve, 
// Хост видит только 6 секунд спустя 0xC0000005, Нет читаемых ошибок. Обнаружение размещено после защиты трубы., 
// Убедитесь, что запись журнала здесь не будет влиять на ситуацию, когда хост не работает. EPIPE. 
const userDataDecision = resolveUserDataDir({
  currentDir: app.getPath('userData'),
  dshHome: dshHomeDir(),
  appMode: APP_MODE,
});
if (userDataDecision.fallback) {
  app.setPath('userData', userDataDecision.dir);
  console.error('[dsh-pet-desktop-helper] userData Недоступно для записи, вернуться к 2', userDataDecision.dir);
} else if (userDataDecision.error) {
  console.error(
    '[dsh-pet-desktop-helper] userData Откат не удался:',
    String(userDataDecision.error.message || userDataDecision.error),
  );
}

// ② Обнаружение хоста: DSH_PET_HOST_PID По хосту spawn при инъекции; Не введено или незаконно → 0 → Не обнаруживать (Не возвращайтесь по ошибке). 
// DPI Экземпляр зонда представляет собой одноразовый кратковременный процесс. (Родительский процесс helper вместо хоста), Не участвуйте в этом механизме. 
const HOST_PID = parseHostPid(process.env.DSH_PET_HOST_PID);
if (!DPI_PROBE && HOST_PID > 0) {
  setInterval(() => {
    if (hostIsGone(HOST_PID)) exitForDeadHost();
  }, HOST_POLL_MS).unref?.();
}

// Windows Прозрачное многослойное окно (WS_EX_LAYERED)в DWM Имеется дефект в аппаратном ускорении синтеза.: При перетаскивании вокруг окна появляются черные рамки, 
// Когда большое прозрачное окно перемещается и закрывает маленькое прозрачное окно, содержимое последнего теряется.. Этот процесс отображает только облегченную анимацию домашних животных. (640×360), Изменение программного синтеза; 
// Нет 2 Windows Различные пути синтеза, Сохранить аппаратное ускорение. 
if (process.platform === 'win32') {
  app.disableHardwareAcceleration();
  // Речь идет только об оборудовании GL, не будет удалено Chromium Валера GPU процесс 2: Установлен виртуальный дисплей (ToDesk / Удаленный рабочий стол IDD и тому подобное)время, 
  // GPU Песочница процесса начнется с STATUS_BREAKPOINT Постоянно происходит сбой, Затем процесс браузера начинается с 0x80000003 Выход, 
  // helper Каждый раз при сбое хост видит только строку кода выхода без какой-либо информации.. Выключить GPU Песочницу можно восстановить (Одиночный тест пройден: 
  // --disable-gpu и --use-angle Неверно 2, --disable-gpu-sandbox Действительно 2). Этот процесс отображает только локальные материалы., 
  // Не загружайте ненадежный контент; Необходимо сохранить настройки среды песочницы DSH_PET_GPU_SANDBOX=1. 
  if (process.env.DSH_PET_GPU_SANDBOX !== '1') {
    app.commandLine.appendSwitch('disable-gpu-sandbox');
  }
}

// Глобальный DPI Линеаризация: Сделать все мониторы одинаковыми scale factor——Поэкранное аффинное преобразование неоднократно переворачивается при перетаскивании через промежутки экрана.
//  («Клон мигает.»). Значение должно быть заблокировано 1, Невозможно использовать главный экран scaleFactor (Фактическое измерение forced=1.5 позволит bounds и
// workArea Противоречиво); Цена состоит в том, что единицей размера становятся физические пиксели., По обнаружению scaleFactor Воспользуйтесь CONFIG.scale смещение 2, 
// Если обнаружение не удалось, оно не будет включено.. См. правила платформы dpi-linearization.js, В этом документе представлены только провода. 

/** DPI/Возможности указателя: Обнаружение масштабирования, Переключатель принудительного масштабирования, petScale и позиция курсора.  */
const dpi = createDpi({
  app,
  screen,
  mainPath: __filename,
  linuxPointer,
  dpiProbe: DPI_PROBE,
  dpiMark: DPI_MARK,
  forceDsf: process.env.DSH_PET_FORCE_DSF,
});

/** bridge Валера 104: DSH_PET_BRIDGE=1 (Инъекция хоста). Зарегистрировать при включении dsh-pet-bridge scheme + Перенаправление каналов */
const BRIDGE = process.env.DSH_PET_BRIDGE === '1';

/** Назначение первого пункта меню (Хост внедряется в соответствии с его собственной формой): 
 *  'desktop'    = DSH Настольное приложение → Вызов главного окна приложения.; 
 *  'standalone' = Автономный режим → Откройте эту машину AI Страница настроек; 
 *  'web'        = dsh web / Почерк start-desktop (Нет такой переменной)→ Браузер по умолчанию для открытия сайта.  */
const OPEN_TARGET_RAW = process.env.DSH_PET_OPEN_TARGET;
const OPEN_TARGET = OPEN_TARGET_RAW === 'desktop' || OPEN_TARGET_RAW === 'standalone' ? OPEN_TARGET_RAW : 'web';
/** Префикс строки протокола (и helper-process.ts Валера BRIDGE_PREFIX последовательный) */
const BRIDGE_PREFIX = 'dsh-pet-bridge:';

if (BRIDGE) {
  // Пользовательский scheme: standard (Разбираемый URL)+ secure (Нажмите https угощение)+ supportFetchAPI (fetch Доступен)
  // + stream (Потоковое видео)+ corsEnabled (Пусть CORS Правила вступают в силу, Сопоставьте ответ ACAO Освобождение головы file:// Исходная страница)
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'dsh-pet-bridge',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: true,
        corsEnabled: true,
      },
    },
  ]);
}

// bridge Соглашение 2: Каждая сторона рендеринга fetch упал до dsh-pet-bridge://, protocol.handle Преобразуйте запрос в одну строку JSON напиши
// stdout Переадресация хоста. Хост в ответ не приближается Номер трубы 0 Валера 107 (Electron Основной процесс находится в Windows Невозможно получить piped stdin), 
// Итак, этот процесс открывает 127.0.0.1 Случайный порт HTTP обратный вызов, Нажмите id Пробуждение ожидающих запросов; Материал возвращает только абсолютный путь., 
// Процесс самостоятельно считывает ответ диска (Двоичный файл не может использовать каналы.). Единый префикс для строк протокола BRIDGE_PREFIX, Хост различает протоколы и регистрирует их соответственно. 

// системный трей: Переключатель отображения рабочего стола. 
// Лоток помещен в этот процесс, потому, что это единственная запись в режиме рабочего стола, которая не заходит в браузер.: определенного питомца display изменено на 2 web/none После 2
// Окно рабочего стола исчезает вместе с собственным меню, вызываемым правой кнопкой мыши., Со стороны рабочего стола можно обрезать только лоток. 
// Это не обязательно: main запись 2 trayEnabled для Возвращается, когда false Не стройте поддоны, если, Хост больше не будет резидентным для этого процесса.. 
// Данные не добавляют новые каналы: И чтение, и запись используют один и тот же метод, используемый на стороне рендеринга. bridge. Меню статично——Каждый раз переключаться display Хост перезагрузится
// Этот процесс (syncDesktop), Новый процесс перестраивает меню с новой конфигурацией, Так что нет необходимости«Проверка обновления меню перестроения Логика»Валера 108. 

const PET_ROUTE = '/dsh-pet-7340';
const ORIGIN = new URL(process.env.DSH_PET_CONFIG_URL || 'http://127.0.0.1:3080/dsh-pet-7340/config').origin;
const TRAY_PLATFORM = trayPlatform(process.platform);

/** Канал с хостом: bridge Возьмите конвейер + Локальный обратный вызов, Иначе HTTP Прямое соединение.  */
const bridge = createBridge({
  isBridge: BRIDGE,
  prefix: BRIDGE_PREFIX,
  origin: ORIGIN,
  token: APP_TOKEN,
  callbackToken: CALLBACK_TOKEN,
  // Должен выйти, когда хост попросит выйти app.quit(): before-quit уничтожит значок в трее (TerminateProcess Жесткое убийство не сработает.)
  onQuit: () => app.quit(),
});

/** Возможности окна: Окно сборки, Зеркало, проникающее во все окно, Трансляция статуса питомца, Два насоса реального времени.  */
const petWindows = createWindows({
  BrowserWindow,
  screen,
  buildDeskGeometry,
  dpi,
  linuxPointer,
  helperDir: __dirname,
  isBridge: BRIDGE,
  openTarget: OPEN_TARGET,
  platform: TRAY_PLATFORM,
  shouldReassertTopmost,
  topmostLevel,
  taskbarWatchdogEnabled: taskbarWatchdogEnabledFromEnv(process.env.DSH_PET_TASKBAR_WATCHDOG),
});
/** Поддон: Переключатель дисплея и вход на выход.  */
const tray = createTray({
  app,
  Tray,
  Menu,
  nativeImage,
  hostRequest: bridge.hostRequest,
  callbackUrl: bridge.callbackUrl,
  isBridge: BRIDGE,
  appMode: APP_MODE,
  petRoute: PET_ROUTE,
  platform: TRAY_PLATFORM,
  helperDir: __dirname,
});

// и before-quit / exitForDeadHost поделился: Значки в трее должны быть явно уничтожены., После завершения процесса он не исчезнет из области уведомлений.. 
// tray.destroy() сам по себе был признан пустым, Неправильное сопоставление null, Добавляйте сюда только«tray Еще не построено»занятость пустой функции. 
destroyTrayIcon = tray.destroy;

/**
 * Перестроение перехвата для схемы приложения: Ни один в одном процессе«Перезапустить helper процесс 2»Эта дорога, Хост отрегулирует положение дисплея после его изменения.——
 * Закрыть окно → Нажмите новый DSH_PET_PETS Перестроить → Обновить проверку лотка. 
 * Режим двойного процесса не регистрируется: Перезапуск процесса сам по себе является перестройкой, Регистрация добавляет еще один путь, по которому никто не пойдет.. 
 */
if (process.env.DSH_PET_IN_PROCESS === '1') {
  globalThis.__dshPetRebuildUi = async () => {
    petWindows.closeAll();
    petWindows.create();
    await tray.refresh();
  };
}

app.whenReady().then(() => {
  // Обнаружение дочерних процессов: На данный момент нет force-device-scale-factor, читать Истинный масштаб главного экрана Windows Валера 109. 
  // Выход отложен на один такт——в ready Непосредственно в обратном вызове app.exit() скоро будет там stdout Разберите процесс перед размещением диска
  if (DPI_PROBE) {
    process.stdout.write(DPI_MARK + screen.getPrimaryDisplay().scaleFactor + '\n');
    setTimeout(() => app.exit(0), 0);
    return;
  }
  console.error(
    '[dsh-pet-desktop-helper] displays: ' +
      JSON.stringify(petWindows.geometry()) +
      ' forcedScaleFactor=' +
      (dpi.forcedScale || 'off') +
      ' primaryScale=' +
      (dpi.primaryScale || 'unknown') +
      ' petScale=' +
      dpi.petScale(),
  );

  if (BRIDGE) {
    // Пользовательский scheme Получать все запросы со стороны рендеринга (Конфигурация/Баланс/Мысли/трансляция/Материал)
    protocol.handle('dsh-pet-bridge', (request) =>
      bridge.handle(request).catch((e) => {
        console.error('[dsh-pet-desktop-helper] bridge handler error:', String(e && e.message ? e.message : e));
        return new Response('dsh-pet: bridge error', {
          status: 502,
          headers: { 'access-control-allow-origin': '*' },
        });
      }),
    );
    bridge.startCallback(); // Сервер обратного вызова ответа хоста (stdin в Electron Основной процесс недоступен, Изменение локального региона HTTP)
  }

  // macOS: Домашние животные на рабочем столе не должны занимать Dock. Не подписываться trayEnabled Связь——Контекстное меню тела питомца по-прежнему доступно., Также можно управлять со стороны рабочего стола. 
  if (TRAY_PLATFORM.hideDock && app.dock) app.dock.hide();

  // Поддон: Нет 3 await (Окна здания и лотки здания независимы друг от друга), внутреннее «я» и т. д. bridge Услуга обратного звонка готова
  void tray.start();

  linuxPointer?.start();
  petWindows.create();

  // Закройте крышку/Пробуждение – самое интенсивное время для восстановления кнопок панели задач.: resume / unlock-screen Затем снова выберите каждого питомца. Использовать после. 
  // powerMonitor Можно использовать только в ready Валера 110, Так что повесьте его здесь, а не вверху модуля. 
  const reassertTaskbar = () => {
    for (const win of petWindows.state.windows.values()) petWindows.keepOffTaskbar(win);
  };
  powerMonitor.on('resume', reassertTaskbar);
  powerMonitor.on('unlock-screen', reassertTaskbar);

  registerIpc({ ipcMain, petWindows, shell, openTarget: OPEN_TARGET, petRoute: PET_ROUTE });
  createDisplaySync({ screen, petWindows, dpi });

  // Самопроверка дыма (По умолчанию выключено): DSH_PET_SMOKE=1 Прибыл скриншот с замедленной съемкой Выход после DSH_PET_SMOKE_OUT Валера 111, 
  // для окна проверки/Рендеринг 2/Ссылка на анимацию. 
  if (process.env.DSH_PET_SMOKE === '1') {
    runSmokeCheck({
      app,
      windows: petWindows.state.windows,
      windowIgnore: petWindows.state.windowIgnore,
      setPointerFallbackPaused: petWindows.setPointerFallbackPaused,
    });
  }
});

// Уничтожать значок в трее при выходе: Если не уничтожен, то будет в Windows Покинуть область уведомлений«Значок призрака» (Он исчезает при наведении на него курсора мыши. Призрак). 
// Все три пути выхода должны быть перекрыты.: ① Пользователь/Хозяин, пожалуйста, покиньте это место. before-quit; ② Хост мертв и пропал exitForDeadHost (app.exit
// Пропустить before-quit, Уничтожить там отдельно); ③ Смена хоста display/Чтобы сохранить конфигурацию, сначала POST /quit Пожалуйста, завершите этот процесс самостоятельно. 
app.on('before-quit', () => {
  petWindows.stopTaskbarWatchdog();
  destroyTrayIcon();
});

app.on('window-all-closed', () => {
  // Самопроверка масштабирования главного экрана да«Сначала закройте окно, Снова окно сборки», Количество окон между двумя действиями на короткое время будет 0; Если создается новое окно, оно на самом деле не закрывается.
  if (petWindows.state.windows.size > 0) return;
  // Резидент в трее: Сохраняйте домашних животных, даже если на рабочем столе их нет., Иначе«Выключить все»Я никогда не смогу вернуться.
  if (tray.exists()) return;
  // Режим приложения: Окно было закрыто перестройкой, Это не пользователь хочет выйти.——Сохраните процесс для следующей перестройки.
  if (process.env.DSH_PET_IN_PROCESS === '1') return;
  app.quit();
});
