/**
 * Рабочий стол Helper Рендеринг входа в порт: Загрузка конфигурации 2, Обработка ошибок, Начало сборки и впрыск материала. 
 * Цепочка зависимостей (index.html Последовательная загрузка): shared-core.js → constants.js → sprite.js → events.js → Этот документ 2. 
 * Единственным источником конфигурации является хост Конечный продукт полимеризации /config Валера 151 (один шаг fetch → S.flattenConfigPets Сгладить), Не может громко сообщить об ошибке и каждый 5s
 * Попробуйте еще раз 4, Никаких тихих секретов. Валера 143 = Ограничивающая рамка для домашних животных + Запас расширения объемного звука, Перемещение домашних животных передается в основной процесс покадрово с этой страницы.. 
 * Поведение домашних животных и системные уведомления не реализованы. (См. sprite.js). 
 * @module dsh-pet/runtime/electron-helper/renderer
 */
'use strict';

// Конфигурация (Громко сообщите об ошибке; не удалось 5s Попробуйте еще раз 4)
function showError(message) {
  console.error('[dsh-pet] ' + message);
  window.__dshPetDebug.configOk = false;
  errorEl.textContent = 'dsh-pet Ошибка конфигурации: ' + message;
  errorEl.classList.add('visible');
}
function hideError() {
  errorEl.classList.remove('visible');
  errorEl.textContent = '';
}
function scheduleReboot() {
  if (bootTimer) return;
  bootTimer = setTimeout(() => {
    bootTimer = null;
    void boot();
  }, 5000);
}

/**
 * Количество последовательных неудачных запусков (Очищается после успешного завершения.). Первый сбой, скорее всего, приведет к возникновению состояния гонки.: Основной процесс не равен bridge Услуга обратного звонка готова
 * Просто создайте окно, Первый кадр fetch окажется пустым; 5s Повторите попытку, и он исцелится сам., Красная полоса не должна мигать. Постоянный сбой — это настоящая ошибка конфигурации., Как обычно, доложите громко. 
 */
let bootFailures = 0;

async function loadConfig() {
  // Единственная запись конфигурации: Хост 4 /config Валера 151 (Объединено и гарантированно будет абсолютно правильным.), Вытягивание на один шаг → Сгладить, Нулевая контрольная сумма
  const res = await fetch(BASE + '/config', { cache: 'no-store' });
  if (!res.ok) throw new Error(`config http ${res.status}`);
  const merged = await res.json();
  // Единый интерфейс 200 + Сущность: Код состояния при сбое по-прежнему 200, Это зависит от организма ok. 
  if (merged && merged.ok === false) throw new Error('config ' + String(merged.reason ?? 'failed'));
  return {
    pets: S.flattenConfigPets(merged),
    // Перетащите физические параметры (Глобальный верхний уровень, Доступно всем домашним животным; В результате слияния были заполнены встроенные значения по умолчанию.)
    physics: (merged && merged.main && merged.main.physics) || S.DEFAULT_PHYSICS,
    // Вывод заблокирован на текущем экране. (корневое поле; В результате слияния были заполнены встроенные значения по умолчанию. false)
    confineToScreen: (merged && merged.main && merged.main.confineToScreen) === true,
    // Нажмите переключатель звукового эффекта. (Глобальная копия, Только чтение main запись; В результате слияния были заполнены встроенные значения по умолчанию. false = Без звука)
    clickSoundEnabled: (merged && merged.main && merged.main.clickSoundEnabled) === true,
    // Запрос плавающего имени (Глобальная копия, Только чтение main запись; Пропало нажатие клавиши true Обработка = Поведение старой конфигурации не изменилось.)
    nameTooltipEnabled: (merged && merged.main && merged.main.nameTooltipEnabled) !== false,
    // Шрифт (Глобальная копия, В результате слияния были заполнены встроенные значения по умолчанию.): Семейство шрифтов вводит сюда глобальные переменные, Размер шрифта рассчитывается каждым питомцем в соответствии с его собственным размером.
    font: (merged && merged.main && merged.main.font) || S.DEFAULT_FONT,
    // Голос: Тон и громкость (По умолчанию общий слой использует тембр по умолчанию. / Обработка максимального объема)
    voiceName: (merged && merged.main && merged.main.voiceName) || '',
    // Громкость используется только на входе воспроизведения., По умолчанию общий уровень обрабатывает максимальный объем, Здесь нет кармана 1
    voiceVolume: merged && merged.main ? merged.main.voiceVolume : undefined,
    // Имя протокола, используемое для вызова окна. (Глобальная копия, Только чтение main запись): точка«Откройте программу»/ Рабочий пузырь всегда IPC Отдайте его основному процессу. 
    // Передать пустую строку при отсутствии ключа, Основной процесс возвращается к открытию сайта в соответствии с нулевым значением.——Имя протокола по умолчанию здесь не копируется. 
    revealScheme: (merged && merged.main && merged.main.revealScheme) || '',
    avatarPreset: (merged && merged.main && merged.main.avatarPreset) || 'sticker-20',
    skinPack: (merged && merged.main && merged.main.skinPack) || 'jonnycapybara',
  };
}

// Начало (Сборка производится только после прохождения проверки конфигурации. sprite; Неспособность громко сообщить об ошибке + 5s Автоматическая повторная попытка)
async function boot() {
  try {
    const cfg = await loadConfig();
    config = cfg;
    // Голос: Это окно зафиксировано на рабочем столе.; тембр 2, Главный переключатель и громкость настраиваются непосредственно из готового продукта., Никакой ленивой загрузки——
    // Отложенная загрузка требует ожидания первого воспроизведения. /config, наткнулся на bridge Переключатель никогда не будет считываться при запуске гонки. (Не удалось прочитать, попробуйте только один раз.). 
    S.setVoiceBase(BASE);
    S.setSurface('desktop');
    S.setVoiceConfig(cfg.voiceName, cfg.voiceVolume);
    bootFailures = 0;
    hideError();
    // Улучшение семейства шрифтов documentElement: Диалоговое окно/Всплывающее окно со счетом зависает. body Далее 2, Невозможно наследовать корневой контейнер питомца., Доступны только глобальные переменные. 
    // Надо подождать /config Установите его, вытащив обратно (Семейство шрифтов из конфигурации). 
    document.documentElement.style.setProperty('--dsh-pet-font-family', S.fontStackOf(cfg.font.family));
    const pets = cfg.pets.filter((p) => S.isDesktopVisible(p.display));
    if (pets.length === 0) {
      // Все домашние животные являются законными только тогда, когда они отображаются на веб-странице., Это не ошибка конфигурации.: Отсутствие домашнего любимца на рабочем столе означает, что в этом окне нет никаких действий., 
      // Тихо уходим, Нет всплывающего окна, Не повторять попытку. Лоток все еще ищет- main запись 2 trayEnabled, не имеет к этому никакого отношения.. 
      // Поток хостов по syncDesktop() Перестроение при изменении конфигурации Helper; Ручной поток необходимо перезапустить самостоятельно.. 
      hideError();
      console.info('[dsh-pet] no desktop pets; closing this helper window (tray kept only if trayEnabled)');
      window.close();
      return;
    }
    // В этом окне отображается только один питомец.: petIndex Нажато основным процессом DSH_PET_PETS Последовательное впрыскивание
    const pet = pets[CONFIG.petIndex];
    if (!pet) {
      showError('petIndex=' + CONFIG.petIndex + ' Список домашних животных на рабочем столе превышен (Итого 2 ' + pets.length + ' Валера 28), В этом окне домашние животные создаваться не будут.');
      scheduleReboot();
      return;
    }
    for (const s of sprites) s.dispose();
    sprites = [new PetSprite(pet)];
    window.__dshPetDebug.configOk = true;
    window.__dshPetDebug.spriteCount = sprites.length;
    for (const s of sprites) s.playIdle();
    startLoops();
  } catch (e) {
    const msg = 'Не удалось загрузить конфигурацию. 2: ' + (e && e.message ? String(e.message) : String(e));
    // Тишина после первого сбоя (Скорее всего, начинается состояние гонки Описание, См. bootFailures Валера 152), в следующий раз 5s Сообщать только в том случае, если повторная попытка по-прежнему не удалась.. 
    bootFailures += 1;
    if (bootFailures > 1) showError(msg);
    else console.error('[dsh-pet] ' + msg + ' (first boot, retrying)');
    scheduleReboot();
  }
}

// Внедрение ресурсов ввода: Пузырьковый шрифт + Нажмите 2/Перетащите значок курсора (Тот же набор материалов, что и в браузере, host Валера 121 /dsh-pet-7340/ Предоставьте)
function injectAssets() {
  const style = document.createElement('style');
  style.textContent =
    '@font-face{font-family:"ShangshouSoftCandy";src:url("' +
    BASE +
    '/font/' +
    encodeURIComponent('Мармеладное тело Шаншоу') +
    '.ttf") format("truetype");font-display:swap;font-weight:400}' +
    '.pet-hit{cursor:url("' +
    BASE +
    '/pic/cursor-grab.png") 16 16, grab}' +
    '.pet-hit.dragging{cursor:url("' +
    BASE +
    '/pic/cursor-grabbing.png") 16 16, grabbing}';
  document.head.appendChild(style);
  // Унификация стиля меню, вызываемого правой кнопкой мыши. (Внедрить ту же копию, что и браузер MENU_CSS)
  const menuStyle = document.createElement('style');
  menuStyle.textContent = S.MENU_CSS;
  document.head.appendChild(menuStyle);
  // Плавающий стиль подсказки (Внедрить ту же копию, что и браузер TOOLTIP_CSS, Заменяет нативный на слое попадания. title Советы)
  const tipStyle = document.createElement('style');
  tipStyle.textContent = S.TOOLTIP_CSS;
  document.head.appendChild(tipStyle);
}

// Изменения геометрии отображения (Изменить разрешение/Масштаб, Экран плагина, Повернуть): Пересчитывается основным процессом, Сторона рендеринга перевешивает область просмотра и ограничивает ее на месте.. 
if (window.petBridge && window.petBridge.onDisplays) {
  window.petBridge.onDisplays((geo) => {
    // Начало области просмотра перед изменением должно находиться в applyDeskGeometry снято ранее: relayout Положитесь на него, чтобы восстановить старые относительные координаты области просмотра до
    // Мировые координаты, В противном случае закройте крышку./Начало области просмотра перемещается при открытии крышки, Домашнее животное будет ошибочно считаться пересекающим границу.. 
    const prevView = { x: VIEW.x, y: VIEW.y, w: VIEW.w, h: VIEW.h };
    if (!applyDeskGeometry(geo)) return;
    for (const s of sprites) s.relayout(prevView);
  });
}

// Когда размер области содержимого окна ненормальный, она реорганизуется в соответствии с текущей позицией.. 
// Охранник: Перетащите/летаю/Никогда не сбрасывайте местоположение в роуминге.——В этих трех состояниях позиция определяется входными данными или физическими данными., И position() будет
// Питомец отступает. customPos. При пересечении экранов Windows Причина встречи WM_DPICHANGED Активно изменять размер окна, Если вы не настороже, вы увидите, как питомец отпрыгнет обратно к предыдущей точке приземления.. 
//
// Второй охранник (issue #403): Повторная отправка невозможна, если местоположение не изменилось setContentBounds. Когда окно отображается на двух экранах с разным масштабированием, 
// Система перезагружается внутри диапазона backing scale, Отправлять один раз при каждом перевороте resize; И position() снова отправит то же сообщение в том виде, в каком оно есть.
// прямоугольник, Снова переверните триггер назад.——Флип усиливается до ~17 раз/секунд непрерывного дрожания. Здесь мы сначала сравниваем размещение, Пропустить, если не изменено. 
window.addEventListener('resize', () => {
  for (const s of sprites) {
    if (s.dragState.active || s.throwRef !== null || s.moveRef !== null) continue;
    s.position();
  }
});

// 1/255 alpha Корректирующий фильтр: Переключатель является общей константой PET_ALPHA_FIX_ENABLED, Статическая таблица стилей не может быть прочитана, 
// Так что завершите переключение здесь class (стиль в index.html Валера html.pet-alpha-fix). 
if (S.PET_ALPHA_FIX_ENABLED) document.documentElement.classList.add('pet-alpha-fix');
injectAssets();
void boot();
