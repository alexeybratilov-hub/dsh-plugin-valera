/**
 * dsh-pet Рабочий стол Helper инфраструктура: Параметры запуска, Геометрия рабочего стола, Глобальное состояние и средства отладки. 
 *
 * Классика script: Валера 121 index.html Последовательная загрузка, предшествует 2 sprite.js / events.js / renderer.js, Объявление верхнего уровня в глобальную лексическую среду. 
 * Безответственное поведение и рендеринг. зависимость shared-core.js Валера window.PetShared введен в основной процесс query Параметры. 
 * @module dsh-pet/runtime/electron-helper/constants
 */
'use strict';

const S = window.PetShared;

const params = new URLSearchParams(location.search);
const CONFIG = {
  configUrl: params.get('configUrl') || 'http://127.0.0.1:3080/dsh-pet-7340/config',
  scale: Number(params.get('scale') || '1'),
  petIndex: Number(params.get('petIndex') || '0'),
  topInsetRatio: Number(params.get('topInsetRatio') || '0'),
  // Зажато ли окно в рабочей зоне системой Оконный менеджер: X11 выглядит вот так (Windows / macOS Разрешить окнам выступать за пределы экрана), 
  // Внедряется основным процессом платформы. Окно не выпирает из экрана при открытии., Основная часть смещена внутри окна. (См. fitWindow). 
  isWindowClampedToWorkArea: params.get('isWindowClampedToWorkArea') === '1',
  // Вертикальный шов между соседними экранами с разным масштабированием (Относительные координаты области просмотра, В порядке возрастания): когда окно охватывает его Chromium будут переворачиваться один за другим
  // backing scale, Телепорт во все окно (issue #403). Сторона рендеринга соответственно убирает прозрачное поле на стороне, обращенной к шву.. 
  // Оставьте первый кадр пустым., applyDeskGeometry Ли Юй VIEW Конвертируйте вместе (Это единственный способ импортировать геометрию.). 
  scaleSeams: [],
};

/**
 * Анализ списка швов: Принято URL query в 2 JSON строка 2, Также принято pet:displays Переданный собственный массив. 
 *
 * Выполнять только проверку формы и нумерацию, Нет преобразования координат: Координаты экрана → Относительные преобразования области просмотра унифицированы в applyDeskGeometry внутри
 * и VIEW Давайте сделаем это вместе (Имеется единственная закрытие для импорта геометрии.), Избегайте смещения швов, вызванного несогласованным временем преобразования между двумя местами.. 
 *
 * @param raw - JSON Строка или числовой массив (Координаты экрана, Физический пиксель). 
 * @returns Совмещение координат экрана x массив; Пустой массив возвращается в случае сбоя анализа или неправильной формы. (= Баланс не списывается., Возврат к старому поведению). 
 */
function parseScaleSeams(raw) {
  if (raw === null || raw === undefined || raw === '') return [];
  try {
    const list = Array.isArray(raw) ? raw : JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.map(Number).filter((v) => Number.isFinite(v));
  } catch {
    return [];
  }
}

// Соглашение о системе координат: Главный процесс в окне setZoomFactor(CONFIG.scale) После 2, DOM Метрика, Координаты события, Геометрия рабочего стола и все такое
// shared Наличие компонентов CSS Пиксель; Физические пиксели, которыми обмениваются с основным процессом, находятся только в toScreen/toLocal Два преобразования, 
// В других местах умножение и деление не допускаются. (Единственной точкой входа для импорта геометрии является applyDeskGeometry). 
function toScreen(v) {
  return v * CONFIG.scale;
}
function toLocal(v) {
  return v / CONFIG.scale;
}
// bridge Валера 104 (DSH_PET_BRIDGE=1): Запросить настройку scheme Перенос в хост-конвейер через основной процесс, обход DSH Настольное приложение 2
// Шлюз доступа через браузер (Он выпускает только запросы с токенами, Процесс самоизвлечения голого плагина HTTP Все 2 403). 
const BRIDGE = params.get('bridge') === '1';
// Назначение первого пункта меню 2 (Основной процесс внедряется в форму хоста): desktop Вызов настольного приложения, standalone Откройте эту машину AI Страница настроек, web Открыть сайт. 
const OPEN_TARGET_RAW = params.get('openTarget');
const OPEN_TARGET = OPEN_TARGET_RAW === 'desktop' || OPEN_TARGET_RAW === 'standalone' ? OPEN_TARGET_RAW : 'web';
// Область просмотра = Охватывающий прямоугольник всех рабочих областей монитора, Это просто начало системы координат и ссылка на преобразование масштаба.; Определение границы выполняется всегда. Объединение AREAS Валера 122
//  (Описанный прямоугольник в неправильном макете содержит большие отверстия, которые не принадлежат ни одному экрану.). Основной процесс выдает физические пиксели, VIEW Да 3 ÷scale После 4 CSS Отдел. 
const VIEW_SCREEN = {
  x: Number(params.get('workAreaX') || 0),
  y: Number(params.get('workAreaY') || 0),
  w: Number(params.get('workAreaW') || (window.screen && window.screen.availWidth) || 1920),
  h: Number(params.get('workAreaH') || (window.screen && window.screen.availHeight) || 1080),
};
const VIEW = {
  x: toLocal(VIEW_SCREEN.x),
  y: toLocal(VIEW_SCREEN.y),
  w: toLocal(VIEW_SCREEN.w),
  h: toLocal(VIEW_SCREEN.h),
};
/** Рабочая область для каждого монитора, Относительные координаты области просмотра (= Координаты экрана − VIEW Происхождение): Бросок/Роуминг/Папка меню убирает их объединение */
let AREAS = [];
/** Меню/Окно чата/Подсказка остается ограниченной рабочей областью, Невозможно войти в строку меню с домашними животными или Dock.  */
let WORK_AREAS = [];
/** Полная панель по монитору (Содержит область панели задач., и AREAS Та же последовательность): Определить, есть ли соседний экран со стороны выхода за пределы поля при броске——
 *  Панель задач выскакивает полоски рабочего пространства по швам как неподходящую стену (См. shared/physics.ts) */
let PANELS = [];
/** Рабочая область главного экрана (Относительные координаты области просмотра): Угловое позиционирование и«Возврат в исходное положение клавиша»Используйте это——Углы ограничивающего прямоугольника могут проваливаться в пустоту. */
let PRIMARY_AREA = null;

/** Геометрия рабочего стола распределена по основному процессу ({hull, areas, panels, primaryIndex}, Координаты экрана)Повесьте трубку VIEW / AREAS / PANELS.  */
function applyDeskGeometry(geo) {
  const hull = geo && geo.hull;
  const list = geo && Array.isArray(geo.areas) ? geo.areas.filter((a) => a && a.width > 0 && a.height > 0) : [];
  if (!hull || !(hull.width > 0) || !(hull.height > 0) || list.length === 0) return false;
  // Основная геометрия процесса — физические пиксели: Один за другим ÷scale Введите 2 CSS Отдел (Единственное замыкание для импорта геометрии)
  VIEW.x = toLocal(hull.x);
  VIEW.y = toLocal(hull.y);
  VIEW.w = toLocal(hull.width);
  VIEW.h = toLocal(hull.height);
  AREAS = S.translateRects(
    list.map((a) => ({ x: toLocal(a.x), y: toLocal(a.y), width: toLocal(a.width), height: toLocal(a.height) })),
    -VIEW.x,
    -VIEW.y,
  );
  const workAreas = geo && Array.isArray(geo.workAreas) && geo.workAreas.length === list.length ? geo.workAreas : list;
  WORK_AREAS = S.translateRects(
    workAreas.map((a) => ({ x: toLocal(a.x), y: toLocal(a.y), width: toLocal(a.width), height: toLocal(a.height) })),
    -VIEW.x,
    -VIEW.y,
  );
  CONFIG.topInsetRatio = Number(geo.topInsetRatio) || 0;
  // Панели расположены в том же порядке, что и рабочее пространство.; отсутствует или не соответствует длине (Старый главный процесс)Перенесено в рабочую область, Сохраните исходное поведение
  const panelsList =
    geo && Array.isArray(geo.panels) && geo.panels.length === list.length
      ? geo.panels.filter((p) => p && p.width > 0 && p.height > 0)
      : null;
  PANELS = S.translateRects(
    (panelsList || list).map((a) => ({
      x: toLocal(a.x),
      y: toLocal(a.y),
      width: toLocal(a.width),
      height: toLocal(a.height),
    })),
    -VIEW.x,
    -VIEW.y,
  );
  const pi = Number(geo.primaryIndex);
  PRIMARY_AREA = AREAS[Number.isInteger(pi) && pi >= 0 && pi < AREAS.length ? pi : 0];
  // В швы входят относительные координаты области просмотра вместе с геометрией. (÷scale Еще раз уменьшить VIEW Происхождение): и AREAS Тот же набор конверсий, 
  // В противном случае после горячей замены шов будет полностью смещен на одну исходную точку видового экрана.. 
  CONFIG.scaleSeams = parseScaleSeams(geo && geo.scaleSeams !== undefined ? geo.scaleSeams : null)
    .map((sx) => toLocal(sx) - VIEW.x)
    .sort((p, q) => p - q);
  return true;
}

// Изменение геометрии первого кадра URL query (position() Используйте его при настройке углов.), Изменения во время выполнения pet:displays нажать. 
// areas/panels отсутствует (Руководство start-desktop / Старый главный процесс)вырождается в«Вся область просмотра представляет собой экран.». 
applyDeskGeometry({
  hull: { x: VIEW_SCREEN.x, y: VIEW_SCREEN.y, width: VIEW_SCREEN.w, height: VIEW_SCREEN.h },
  areas: (() => {
    try {
      const parsed = JSON.parse(params.get('areas') || '[]');
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* Упасть на дно одного прямоугольного мешка. */
    }
    return [{ x: VIEW_SCREEN.x, y: VIEW_SCREEN.y, width: VIEW_SCREEN.w, height: VIEW_SCREEN.h }];
  })(),
  panels: (() => {
    try {
      const parsed = JSON.parse(params.get('panels') || '[]');
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* упал в низ панели ниже (= рабочая область) */
    }
    return null;
  })(),
  primaryIndex: Number(params.get('primaryIndex') || 0),
  // Вертикальные швы между соседними экранами с разным масштабированием (Координаты экрана): Первый кадр должен иметь, В противном случае окно в первом кадре открытия все равно будет зашито один раз. префикс
  scaleSeams: params.get('scaleSeams') || null,
  workAreas: (() => {
    try {
      return JSON.parse(params.get('workAreas') || 'null');
    } catch {
      return null;
    }
  })(),
  topInsetRatio: CONFIG.topInsetRatio,
});
const ORIGIN = new URL(CONFIG.configUrl).origin;
/** Хост 4 /dsh-pet-7340 Валера 123: bridge Настроить scheme (Перенаправление основного процесса), Иначе HTTP Прямое подключение к хосту */
const BASE = BRIDGE ? 'dsh-pet-bridge://dsh-pet/dsh-pet-7340' : ORIGIN + '/dsh-pet-7340';
const STATE_URL = BASE + '/state'; // Опрос единого статуса S: Интерфейс 1s Единственный источник данных для опроса (Баланс/Рабочий статус/Уведомление/говори)
const BALANCE_URL = BASE + '/balance'; // Действие по обновлению баланса (POST, напиши S; Сами данные начинаются с /state Читать)
const ENVIRONMENT_URL = BASE + '/environment'; // Действие запроса среды (POST, Принудительное обновление и запись sections.env)
const FOCUS_SESSION_URL = BASE + '/focus-session'; // Перейти к действию в диалоге (POST, напиши sections.focusSession; Страница будет соответственно обрезана.)
const WHISPER_URL = BASE + '/whisper';
// Репортажи в прямом эфире (Сторона рендеринга → Хост 4, Внутренний канал): Использование третьими лицами GET /pose Прочитайте этот снимок, сохраненный хостом
const POSE_REPORT_URL = BASE + '/pose/report';
// Интервал регулирования для отчетов в режиме реального времени (ms). sendBounds Переезд/Вызывается покадрово при броске, необходимо объединить; и должен принести trailing edge
//  (Прочитайте текущее значение и нажмите его один раз.), В противном случае то, что читает третья сторона, всегда будет позицией на полпути движения., и об ошибках не сообщается. 
const POSE_THROTTLE_MS = 400;
const BUBBLE_DURATION_MS = 10 * 1000; // Баланс/Длительность отображения всплывающей подсказки (Совместимо с браузером: Регулярно пропадает, Отделение от анимации)
// Длительность анимации всплывающего пузырька речи (ms): и index.html Валера popOut То же значение, Пузыри фактически закрываются только после воспроизведения анимации. (с помощью браузера WHISPER_POP_MS последовательный)
const WHISPER_POP_MS = 420;
// Ожидание перед изменением содержимого пузырька баланса (ms): и .pet-bubble Валера opacity Переход такой же, как и .25s, Изменение после исчезновения, 
// В противном случае содержимое будет заменено полупрозрачным. = Виден резкий вырез (с помощью браузера bubble.ts То же значение)
const BALANCE_FADE_MS = 250;
// /state Длительная продолжительность ожидания опроса (То же значение, что и на стороне браузера): Хост может зависать максимум на это время, если версия остается неизменной., Вернитесь, как только поменяются листья.. 
const STATE_WAIT_MS = 1000;
// Расширение вокруг окна = Соотношение × Размер питомца: Зарезервируйте место для всплывающих окон и всплывающих окон., Развернутая область прозрачна и доступна по клику.. 
const WINDOW_MARGIN_RATIO = 0.5;

const rootEl = document.getElementById('root');
const errorEl = document.getElementById('pet-error');
let config = null; // { pets: Список примеров готового продукта после сведения, physics, confineToScreen, clickSoundEnabled } (loadConfig заполнить)
let sprites = []; // PetSprite[] (В этом окне содержится только один питомец.)
let balance = null; // BalanceState (Это окно доступно для одиноких домашних животных)
let balanceTick = 0;
let balanceNoticeKey = null; // Причина недоступности, которую запрашивали в прошлый раз. (reason:provider): Воспроизведение только при изменении причины. (Определить в shared)
let workTick = 0; // Связь с рабочим статусом tick: /state Валера sections.workStatus counter Изменения увеличиваются
let bootTimer = null;
let loopsStarted = false;

// Отладочный крючок: Для самопроверки дыма и устранения неполадок. (Ошибка 2/Конфигурация/Пузыри/Статус меню)
window.__dshPetDebug = {
  errors: [],
  configOk: false,
  spriteCount: 0,
  lastBubbleTitle: '',
  lastBalanceOk: null,
  menuOpen: false,
  chatOpen: false,
  bootAt: Date.now(),
};
window.addEventListener('error', (event) => {
  window.__dshPetDebug.errors.push(String(event.message || event.error));
});
