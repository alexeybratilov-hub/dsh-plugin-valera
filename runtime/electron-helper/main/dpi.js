'use strict';
/**
 * DPI и указатели: Обнаружение и кэширование масштабирования главного экрана, Переключатель принудительного масштабирования, Сторона рендеринга scale Преобразование, Позиция курсора. 
 *
 * Линеаризацию необходимо выполнить до ready раньше appendSwitch, Итак, фабрика main.js Звонок верхнего уровня; Обнаружение повторного использования одного и того же подпроцесса
 * main.js (mainPath входящий), Введите только одну строку scaleFactor Просто выйдите. Установить приоритет кэша при запуске; Кэш имеет старое значение (потоковая передача, 
 * Удаленный рабочий стол изменен на масштабирование)Окно будет построено с неправильным кратным, Зависимость во время выполнения displays самообследование + setPrimaryScale Исправление. 
 * @module dsh-pet/runtime/electron-helper/main-dpi
 */

const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { shouldLinearize, resolveForcedScale, resolvePetScale } = require('../dpi-linearization.js');

/**
 * Сделано DPI/Возможности указателя. 
 *
 * @param deps.app - Electron app (userData Пути и переключатели командной строки). 
 * @param deps.screen - Electron screen (Секреты масштабирования главного экрана и курсора Абсолютный путь к). 
 * @param deps.mainPath - main.js Валера 131: Обнаружено, что дочернему процессу необходимо перезапустить тот же сценарий.. 
 * @param deps.linuxPointer - Linux Валера X11 Поставщик указателей; Другие платформы null. 
 * @param deps.dpiProbe - На этот раз-«Печатать только масштаб Подпроцесс обнаружения»Валера 132. 
 * @param deps.dpiMark - Префикс токена в выходных данных обнаружения. 
 * @param deps.forceDsf - DSH_PET_FORCE_DSF исходное значение (Не установлено, т.е. undefined). 
 */
function createDpi({ app, screen, mainPath, linuxPointer, dpiProbe, dpiMark, forceDsf }) {
  /**
   * Текущая позиция курсора Значение (DIP). 
   * Linux: X11 QueryPointer в реальном времени 2 (Физический пиксель ÷ Масштаб); Остальные платформы или запросы еще не готовы: Electron родной API. 
   */
  function currentPointer() {
    const raw = linuxPointer && linuxPointer.get();
    if (!raw) return screen.getCursorScreenPoint();
    const scale = screen.getPrimaryDisplay().scaleFactor || 1;
    return scale === 1 ? raw : { x: Math.round(raw.x / scale), y: Math.round(raw.y / scale) };
  }

  /** Файл кэша масштабирования главного экрана (userData в ready Доступно ранее) */
  function dpiCacheFile() {
    return path.join(app.getPath('userData'), 'primary-scale.json');
  }

  function readCachedPrimaryScale() {
    try {
      const v = Number(JSON.parse(readFileSync(dpiCacheFile(), 'utf8')).scaleFactor);
      return Number.isFinite(v) && v > 0 ? v : 0;
    } catch {
      return 0; // Первый запуск/Файл поврежден.: Рассматривать как отсутствие кеша, Повторное обнаружение
    }
  }

  /**
   * Кэш записи. 
   *
   * @param value - Увеличение главного экрана. 
   * @returns Успешна ли запись; Звонящий должен иметь возможность четко объяснить, когда запись не удалась.«Старое значение все равно будет считано при следующем холодном запуске.». 
   */
  function writeCachedPrimaryScale(value) {
    try {
      writeFileSync(dpiCacheFile(), JSON.stringify({ scaleFactor: value }), 'utf8');
      return true;
    } catch (e) {
      console.error('[dsh-pet-desktop-helper] write dpi cache failed:', String(e && e.message ? e.message : e));
      return false;
    }
  }

  /** Захват выходных данных дочернего процесса обнаружения. scaleFactor (0 = Не пойман) */
  function parseProbeOutput(text) {
    const m = new RegExp(dpiMark + '([0-9.]+)').exec(String(text || ''));
    const v = m ? Number(m[1]) : 0;
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  /** Определить настройки среды и времени ожидания дочернего процесса. */
  function dpiProbeOptions() {
    return {
      env: { ...process.env, DSH_PET_DPI_PROBE: '1', DSH_PET_BRIDGE: '0', DSH_PET_SMOKE: '0' },
      timeout: 20000,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    };
  }

  /**
   * Переключатели командной строки для обнаружения дочерних процессов. 
   *
   * Должен быть таким же, как основной процесс: На машине, на которой не удается запустить песочницу, Вместо этого будет использоваться автоматический резерв хоста --no-sandbox, Обнаружить, если не принесён
   * Как только запускается дочерний процесс 0x80000003, Основной процесс жив, Кэш никогда не может быть записан., Каждый раз при включении телефона нечего искать. 
   */
  function dpiProbeArgs() {
    const args = [];
    if (app.commandLine.hasSwitch?.('no-sandbox')) args.push('--no-sandbox');
    // Wayland Хост принудительно запускает основной процесс в рамках сеанса --ozone-platform=x11, Подпроцесс обнаружения должен прозрачно передавать данные на тот же бэкэнд., В противном случае получите оригинал Wayland Значение масштабирования неверно указано.
    const ozone = app.commandLine.getSwitchValue?.('ozone-platform');
    if (typeof ozone === 'string' && ozone) args.push('--ozone-platform=' + ozone);
    return args;
  }

  /** Запустите подпроцесс обнаружения, чтобы прочитать главный экран. scaleFactor (то же самое electron + то же самое main.js, Иди 2 dpiProbe ветка) */
  function probePrimaryScale() {
    let out = '';
    try {
      out = execFileSync(process.execPath, [...dpiProbeArgs(), mainPath, '--dsh-pet-dpi-probe'], dpiProbeOptions());
    } catch (e) {
      // Только признавать stdout, Код выхода не распознан: Не открывая окно Electron Настройка процесса app.exit() в Windows Иногда 2
      // 0xC0000005 (Нарушение доступа к периоду выхода), Но к тому времени значение уже было записано, Выбрасывать его — пустая трата времени на холодный старт.. 
      out = e && e.stdout ? String(e.stdout) : '';
      if (!parseProbeOutput(out)) {
        const detail = [
          e && e.status !== undefined ? 'status=' + e.status : '',
          e && e.stderr ? 'stderr=' + String(e.stderr).trim().slice(0, 300) : '',
        ]
          .filter(Boolean)
          .join(' ');
        console.error(
          '[dsh-pet-desktop-helper] dpi probe failed:',
          String(e && e.message ? e.message : e).split('\n')[0],
          detail,
        );
        return 0; // Не удалось обнаружить 3: Не добавлять switch, Возврат к экрану за экраном DIP поведение
      }
    }
    const v = parseProbeOutput(out);
    if (v > 0) writeCachedPrimaryScale(v);
    return v;
  }

  /**
   * Асинхронное исследование реального масштабирования главного экрана. 
   *
   * Самопроверка во время выполнения происходит, когда питомец уже движется., Невозможно заблокировать основной процесс, например запуск. 0.3–0.6 секунд. Эта функция не записывает в кэш, 
   * Вызывающий решает, следует ли writeCachedPrimaryScale. 
   *
   * @returns Реальный зум; Когда обнаружение не удалось или на выходе нет значения 0 (Не бросайте). 
   */
  function probePrimaryScaleAsync() {
    return new Promise((resolve) => {
      const done = (error, stdout) => {
        // Тот же калибр, что и синхронизированная версия: Код выхода не учитывается, stdout Если в этом есть ценность, это имеет значение. (Нарушение прав доступа в период выхода не влияет на записанные значения.)
        const value = parseProbeOutput(stdout);
        if (!(value > 0) && error) {
          console.error(
            '[dsh-pet-desktop-helper] dpi probe failed:',
            String(error && error.message ? error.message : error).split('\n')[0],
          );
        }
        resolve(value);
      };
      try {
        execFile(process.execPath, [...dpiProbeArgs(), mainPath, '--dsh-pet-dpi-probe'], dpiProbeOptions(), done);
      } catch (error) {
        console.error(
          '[dsh-pet-desktop-helper] dpi probe failed:',
          String(error && error.message ? error.message : error).split('\n')[0],
        );
        resolve(0);
      }
    });
  }

  /** Настоящий главный экран scaleFactor (Результаты обнаружения; 0 = Неизвестно). После включения линеаризации screen API Могу только сообщить 1, На это можно положиться только.  */
  let PRIMARY_SCALE = 0;
  /** Действует фактическое принудительное масштабирование (0 = Не включено 4, До ремонта система координат остается поэкранной. DIP) */
  let FORCED_SCALE = 0;
  if (shouldLinearize({ platform: process.platform, dpiProbe, forceDsf })) {
    // Ошибка обнаружения может перерасти только в"Никакой компенсации", не может поместить весь helper Забери: Токен с ограниченным доступом
    // getPath('userData') может не обнаружить дочерние процессы, Процесс будет проходить в ready завершилось напрямую, без логов. 
    try {
      PRIMARY_SCALE = readCachedPrimaryScale() || probePrimaryScale();
      const forced = resolveForcedScale({ forceDsf, primaryScale: PRIMARY_SCALE });
      if (forced > 0) {
        app.commandLine.appendSwitch('force-device-scale-factor', String(forced));
        FORCED_SCALE = forced;
      }
    } catch (error) {
      console.error(
        '[dsh-pet-desktop-helper] dpi Не удалось обнаружить 3, Нажмите, чтобы продолжить без компенсации.:',
        String(error && error.message ? error.message : error),
      );
      PRIMARY_SCALE = 0;
      FORCED_SCALE = 0;
    }
  }

  /**
   * Правильное масштабирование рабочего экрана при запуске.. Позже вызывающий абонент должен перестроить окно, petScale() упадет в новое окно. 
   *
   * @param value - Обнаружено истинное масштабирование; Игнорировать, если это не число или положительное число.. 
   */
  function setPrimaryScale(value) {
    const scale = Number(value);
    if (Number.isFinite(scale) && scale > 0) PRIMARY_SCALE = scale;
  }

  /**
   * Сторона рендеринга 2 CONFIG.scale: Тест, предоставленный хостом × Физическая компенсация пикселей. 
   * После включения линеаризации 2 1 логический пиксель = 1 Физический пиксель, Домашние животные могут вернуться к исходному виду, нажав на главный экран.. 
   */
  function petScale() {
    return resolvePetScale({
      baseScale: process.env.DSH_PET_SCALE,
      primaryScale: PRIMARY_SCALE,
      forcedScale: FORCED_SCALE,
    });
  }

  return {
    currentPointer,
    dpiProbeArgs,
    petScale,
    probePrimaryScale,
    probePrimaryScaleAsync,
    readCachedPrimaryScale,
    setPrimaryScale,
    writeCachedPrimaryScale,
    get primaryScale() {
      return PRIMARY_SCALE;
    },
    get forcedScale() {
      return FORCED_SCALE;
    },
  };
}

module.exports = { createDpi };
