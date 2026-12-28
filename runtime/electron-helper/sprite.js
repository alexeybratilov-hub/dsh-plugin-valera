/**
 * dsh-pet Рабочий стол Helper Валера 173 (PetSprite класс): Воспроизвести, Перетащите 2, Столкновение между окнами, Нажмите, чтобы проникнуть, 
 * Меню, вызываемое правой кнопкой мыши, Всплывающее окно чата и пузырьковый рендеринг. 
 * Связывание событий (Баланс/Мысли/трансляция/Рабочий статус)нет в этом файле, См. events.js; Чистая логика и константы происходят из shared-core.js. 
 * зависимость constants.js глобальный, необходимо загрузить позже. всегда выполняется: Все смещения 2 sendBounds упал в окно, Межпроцессный обмен всегда
 * в toScreen/toLocal Крупным планом. 
 * @module dsh-pet/runtime/electron-helper/sprite
 */
'use strict';

// Щелкните левой кнопкой мыши + Клавиши-модификаторы = «Вызовите DSH»сочетания клавиш. Windows / Linux Использовать Ctrl; macOS вкл. Ctrl+Левая кнопка — это системная правая кнопка.
//  (Сначала активируйте contextmenu, Не могу получить click), Поэтому используйте вместо этого Cmd. Копия сочетания клавиш создается в соответствии с платформой., Определите единый ход isOpenShortcut. 
const OPEN_SHORTCUT_HINT = /Mac/i.test(navigator.platform || navigator.userAgent) ? 'Cmd+Щелкните левой кнопкой мыши' : 'Ctrl+Щелкните левой кнопкой мыши';
/** Нажата ли эта кнопка- Клавиши-модификаторы для«Вызовите DSH»Валера 174 (Ctrl / Cmd) */
const isOpenShortcut = (e) => !!(e && (e.ctrlKey || e.metaKey));

// Звуковой эффект щелчка: Тот же набор параметров, что и у браузера (Синглтон audio, Громкость 0.5, 100ms Дроссель, Без звука в случае сбоя). 
// Канал мультиплексного материала Режим: bridge извлекает звук из основного процесса, Обычный режим все еще работает HTTP. 
const CLICK_SOUND_URL = BASE + '/sound/click-duck.wav';
const CLICK_SOUND_VOLUME = 0.5;
const CLICK_SOUND_THROTTLE_MS = 100;
let clickAudio = null;
let lastClickSoundAt = 0;
const playClickSound = () => {
  // Переключение со стандартной конфигурации main.clickSoundEnabled (renderer.js Валера loadConfig Принесите); Если отсутствует, звук будет отключен.
  if (!config || config.clickSoundEnabled !== true) return;
  const now = Date.now();
  if (now - lastClickSoundAt < CLICK_SOUND_THROTTLE_MS) return;
  lastClickSoundAt = now;
  try {
    clickAudio = clickAudio || new Audio(CLICK_SOUND_URL);
    clickAudio.volume = CLICK_SOUND_VOLUME;
    clickAudio.currentTime = 0;
    const p = clickAudio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* Аудио недоступно: Молча игнорировать */
  }
};

// Одинокий питомец: Поведение и браузеры PetCard последовательный, Чистая логика исходит из src/shared
class PetSprite {
  constructor(pet) {
    this.pet = pet; // Раздел конфигурации этого питомца (Пример готового продукта после выравнивания, Поля начального уровня унесены)
    // Масштабирование на уровне страницы (Главный процесс в окне setZoomFactor)Единообразно увеличить все окно: pet.size Вот это 2 CSS Данные пикселей, 
    // Больше никакого ручного умножения CONFIG.scale; Межпроцессный обмен constants.js Валера toScreen/toLocal Крупным планом. 
    this.size = pet.size;
    this.height = (this.size * 9) / 16;
    this.halfW = this.size / 2;
    this.halfH = this.height / 2;
    this.bottomPad = (this.size * (9 / 16) * (S.CANVAS_H - S.FEET_Y)) / S.CANVAS_H;
    // Высота окна = Высокий уровень + Повышенные подошвы ног. (stage был translateY(bottomPad) Нижняя граница, Предотвратить обрезку нижней части окна)
    this.winH = this.height + this.bottomPad;
    // Интерактивная область = Область поражения тела (пикселей, Координаты окна). Только браузер 2 .dsh-pet-hit Интерактивный, Рабочий стол строго выровнен: 
    // За пределами зоны попадания (Содержит прозрачные пиксели.)Всегда проникать в базовое приложение. HIT_BOX Да 3 640×360 Координаты сцены: x Масштабировать по ширине окна, 
    // y Помимо высоты сцены нам также нужно добавить bottomPad (Сцена перенесена вниз). 
    this.hitRect = {
      x: (S.HIT_BOX.x0 / 640) * this.size,
      y: this.bottomPad + (S.HIT_BOX.y0 / 360) * this.height,
      w: ((S.HIT_BOX.x1 - S.HIT_BOX.x0) / 640) * this.size,
      h: ((S.HIT_BOX.y1 - S.HIT_BOX.y0) / 360) * this.height,
    };
    window.__dshPetDebug.hitRect = this.hitRect;
    // Прозрачные поля слева и справа (Тело питомца находится по центру видеоблока.): Сделайте границу по размеру тела——Питомцы могут подходить к краю экрана, Но тело никогда не переходит черту. 
    this.sideAllow = (S.HIT_BOX.x0 / 640) * this.size;
    window.__dshPetDebug.sideAllow = this.sideAllow;
    // Расширение вокруг окна: Влево и вправо = WINDOW_MARGIN_RATIO×Размер питомца; Верхнее поле рассчитывается на основе максимальной высоты пузырька и панели задач.——
    // Оба размера шрифта привязки, домашнее животное привязки поля окна, Когда питомец становится меньше или размер шрифта фиксирован, половина питомца не помещается., Верхняя часть будет обрезана по верхнему краю окна. 
    // Поля прозрачны и просвечиваются по клику., Повышение температуры не имеет побочных эффектов.; Но у него больше нет четырёх сторон, равных друг другу, Следовательно, область попадания должна рассчитываться основным процессом в соответствии с полученным значением.. 
    const m = this.size * WINDOW_MARGIN_RATIO;
    const fontConf = pet.font || config.font || S.DEFAULT_FONT;
    this.margin = {
      t: Math.max(
        m,
        S.bubbleTopMarginPx(fontConf, this.size),
        S.todoPanelTopMarginPx(fontConf, this.size),
        // Высота панели заметок меняется в зависимости от увеличения конфигурации.; В противном случае верхний край панели будет обрезан верхним краем окна после увеличения.. 
        S.notePanelTopMarginPx(fontConf, this.size, pet.notePanelScale),
      ),
      r: m,
      b: m,
      l: m,
    };
    // Смещение тела внутри окна: Эквивалент вышеуказанного поля, если оно не ограничено, Окно становится больше, когда система прижимает его обратно к рабочей области. (См. fitWindow). 
    // Все 4«Начало окна = Положение тела Его необходимо использовать при выводе − смещение»Валера 175, Больше нельзя уменьшить напрямую. margin. 
    this.winOffset = { x: this.margin.l, y: this.margin.t };
    window.__dshPetDebug.winOffset = { x: this.margin.l, y: this.margin.t };
    // Левый верхний угол рамки питомца находится на[рабочая область]Позиция в системе координат (Местоположение этого окна = Местоположение питомца)
    this.pos = { x: 0, y: 0 };

    // Настройка производных полей: Сведенные экземпляры имеют приоритет, Во-вторых, в целом, Наконец-то встроенный дефолтный. 
    // Перетащите физические параметры
    this.physics = pet.physics || config.physics || S.DEFAULT_PHYSICS;
    // Шрифт: Размер шрифта рассчитывается в соответствии с размером этого питомца; Семейство шрифтов renderer.js инъекция documentElement (fontConf См. выше, Та же копия используется для верхнего поля.)
    this.font = fontConf;
    // Вывод заблокирован на текущем экране.: true = Отскакивает только в той части экрана, где вы отпустили (Используйте трещины экрана в качестве стен), false = Летайте по экранам как обычно
    this.confineToScreen = pet.confineToScreen === true || config.confineToScreen === true;
    // Корневая кнопка материала assetRoot (Файл Питомец = Префикс файла конфигурации, Несколько экземпляров используют один и тот же каталог материалов)или домашнее животное id отступить
    this.assetRoot = pet.assetRoot || pet.id;
    this.assetBase = BASE + '/thumb/' + encodeURIComponent(this.assetRoot) + '/';

    this.initPlayback(pet);
    this.initMotion();
    this.initPanels();
    this.buildDom();
    this.bindEvents();
  }

  dispose() {
    this.ac.abort();
    this.inputRegionMutation.disconnect();
    this.inputRegionResize.disconnect();
    this.inputRegionElements.clear();
    if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
    if (this.whisperTimer !== null) window.clearTimeout(this.whisperTimer);
    if (this.bubbleChunkTimer !== undefined && this.bubbleChunkTimer !== null) window.clearTimeout(this.bubbleChunkTimer);
    if (this.workTimer !== null) window.clearTimeout(this.workTimer);
    if (this.visualTimer !== null) { window.clearTimeout(this.visualTimer); this.visualTimer = null; }
    if (this.chatMount) {
      this.chatMount.close();
      this.chatMount = null;
    }
    this.closeMenu();
    this.stopThrow();
    this.stopDragFollow();
    this.stopSquash();
    this.stopMove();
    this.el.remove();
  }

  get facing() {
    return this._facing;
  }

  set facing(next) {
    const value = next === 'right' ? 'right' : 'left';
    if (this._facing === value) return;
    this._facing = value;
    this.markPoseDirty();
  }

  /** Ситуация изменилась → Оставьте это дросселю (Непрерывные изменения объединяются в один сброс) */
  markPoseDirty() {
    if (this.poseTimer !== null) return;
    this.poseTimer = window.setTimeout(() => {
      this.poseTimer = null;
      this.reportPose();
    }, POSE_THROTTLE_MS);
  }

  /**
   * Отправьте текущую прямую трансляцию на хост (`POST /pose/report`). считывает текущее значение, Таким образом, непрерывные изменения в пределах окна регулирования затрагивают только последний кадр.. 
   *
   * Координаты и POST /position Тот же калибр 2: Нормализация центра домашних животных 0~1, Базой является ограничивающий прямоугольник объединения всех экранов. (VIEW); 
   * В противном случае считанное значение невозможно будет вернуть обратно. /position. 
   */
  reportPose() {
    if (!this.pos) return; // Еще не поставил на место (position() Перед первым звонком): Не сообщается, Не нажимайте 0,0
    const body = {
      x: (this.pos.x + this.halfW) / VIEW.w,
      y: (this.pos.y + this.halfH) / VIEW.h,
      facing: this._facing,
    };
    void S.postAction(POSE_REPORT_URL + '?pet=' + encodeURIComponent(this.pet.id), body).then((ok) => {
      if (!ok) console.warn('[dsh-pet] Оперативный отчет не доставлен pet=' + this.pet.id);
    });
  }

  sendBounds(px, py) {
    this.pos = { x: Math.round(px), y: Math.round(py) };
    // Размещение окон и отчетность: Когда система прижимает окно обратно к рабочей области, Зафиксированная величина преобразуется в смещение тела внутри окна. (См. fitWindow)
    const fit = this.fitWindow();
    // Смещение имеет верхний предел: Когда желаемое местоположение находится за пределами достижимого диапазона, Основной корпус может остановиться только в фактической достижимой позиции.. Здесь pos Верните реальность, 
    // Иначе«Хочу 2»и«Рендеринг 2»Чем хуже, тем дальше——Чтобы перетащить назад, сначала нужно заполнить это пустое место, Передвигаться могут только домашние животные., Похоже, я не могу перетащить его обратно. 
    this.pos = { x: Math.round(fit.x + fit.offsetX), y: Math.round(fit.y + fit.offsetY) };
    window.__dshPetDebug.dragPos = { x: this.pos.x, y: this.pos.y };
    // Пропустить отправку отчета, если место размещения точно такое же, как и в прошлый раз. (issue #403): Обновление системы backing scale Могу отправить resize, 
    // resize Настройка процессора position() Повторно отправить тот же прямоугольник, что и есть, Снова переверните триггер назад., Флип усиливается до непрерывного джиттера. 
    // Ключ должен содержать смещение тела: Положение окна не меняется при его зажатии, Основное тело все еще движется внутри окна., Ложноотрицательный результат приведет к тому, что зона попадания останется на старом месте.. 
    const fitKey = S.windowFitKey(fit);
    if (this._lastFitKey !== fitKey) {
      this._lastFitKey = fitKey;
      this.reportWindow(fit);
    }
    this.chatMount?.refreshLayout();
    // Местоположение изменено: Подсказка следует за курсором., И курсор сохраняет координаты области просмотра, Окно необходимо переставлять сразу после его перемещения., В противном случае приглашение исчезнет вместе с окном.. 
    // Сброс только при отображении (Роуминг корректирует эту функцию покадрово, Не делайте ненужных действий, если подсказка не отображается. DOM напиши 2). 
    if (this.tipOn) this.renderTip();
    // Живите грязно (Отчеты о дроссельной заслонке, См. markPoseDirty): Все перемещения заканчиваются на этой функции, Так что одного места тут достаточно
    this.markPoseDirty();
  }

  // Угол/поле 4 → Положение тела Его необходимо использовать при выводе; Перетащите и щелкните местоположение в сеансе. (Пропорция)Восстановить. 
  // Граница определяется только sendBounds отвечает за размещение окон., и то же правило, что и для веб-страницы: Зона попадания должна выходить как минимум 24px на экране 2, Остальное можно вывесить. 
  position() {
    const W = VIEW.w;
    const H = VIEW.h;
    let x;
    let y;
    if (this.customPos) {
      x = this.customPos.rx * W - this.halfW;
      y = this.customPos.ry * H - this.halfH;
    } else {
      // Углы занимают главный экран вместо окружающего его прямоугольника.: Углы окружающего прямоугольника в неправильной многоэкранной компоновке не могут принадлежать какому-либо монитору., 
      // Питомцы, оснащенные этим углом, станут невидимыми при включении.. 
      const anchor = S.anchorPixel({
        corner: this.pet.position.corner,
        // marginX/marginY — абсолютный пиксель в конфигурации.: Масштабирование на уровне страницы было унифицировано для увеличения всего окна., Значения конфигурации больше не умножаются на scale
        marginX: this.pet.position.marginX,
        // macOS Хитбокс тела с выравниванием по верхнему краю, Удалите пустое пространство над холстом анимации.. 
        marginY:
          this.pet.position.marginY -
          (this.pet.position.corner.startsWith('top-') ? this.size * CONFIG.topInsetRatio : 0),
        size: this.size,
        W,
        H,
        area: PRIMARY_AREA || undefined,
      });
      x = anchor.x;
      y = anchor.y;
    }
    this.sendBounds(x, y);
  }

  /** Пространство (экран за экраном AABB). AREAS/PANELS Изменено relayout() Очистить и перестроить——Пересчитывать каждый кадр во время полета слишком расточительно. */
  throwSpaceOf() {
    if (!this.space || this.space.areas !== AREAS || this.space.panels !== PANELS) {
      this.space = S.throwSpace({ areas: AREAS, panels: PANELS, size: this.size, sideAllow: this.sideAllow });
      for (const b of this.space.bounds) b.minY -= this.size * CONFIG.topInsetRatio;
    }
    return this.space;
  }

  /**
   * Перемонтируйте на место после изменения геометрии дисплея.: Недопустимое пространство для вывода, и вытащите питомца обратно в видимую область из положения, которое может стать дырой.. 
   * Он не перемещается при перетаскивании (Пользователь держит), Не двигается даже во время полета (Следующий кадр физики будет обрезан в соответствии с новой границей.). 
   *
   * Положение углового режима является декларативным: Каждый раз нажимайте новое рабочее пространство главного экрана, Настройка пересчета углов и полей, Результаты фиксации никогда не записываются как позиции.——
   * Доступ к удаленному рабочему столу сначала предоставляет временный большой экран, а затем сужает его., Просто запишите это«Идите за угол»становится«Заблокировано по правому краю.». 
   * Пользовательские позиции пересчитываются в соответствии с пропорциями области просмотра., Сохранять мировые координаты. 
   */
  relayout(prevView) {
    this.space = null;
    // Изменилась геометрия: Недопустимый контрольный показатель дедупликации размещения., Окно должно быть сброшено для следующего кадра (с основным процессом lastRequestedBounds То же правило 2)
    this._lastFitKey = null;
    if (this.dragState.active || this.throwRef !== null) return;
    this.stopMove();
    if (!this.pos) {
      // Еще не поставил на место (position() Перед первым звонком): Нет старой должности, которую можно было бы сохранить, Позиционируйте непосредственно в соответствии с новой геометрией.
      this.position();
      return;
    }
    if (this.customPos) {
      const from = prevView || VIEW;
      const centerOld = { x: this.pos.x + this.halfW, y: this.pos.y + this.halfH };
      const center = S.rebaseCenter(centerOld, from, VIEW, AREAS);
      this.customPos = { rx: center.x / VIEW.w, ry: center.y / VIEW.h };
    }
    this.position();
  }

  currentCenterX() {
    if (this.customPos) return this.customPos.rx * VIEW.w;
    return this.pos.x + this.halfW;
  }
  currentCenterY() {
    if (this.customPos) return this.customPos.ry * VIEW.h;
    return this.pos.y + this.halfH;
  }

  /**
   * Отчет о получении воспроизведения: Сообщите организатору истинный статус этого видео по запросу.. 
   *
   * Только для сторонних сервисов по требованию (С playbackId)Отчет 2, Не сообщается о самостоятельной трансляции анимации——Знает только хост«Принято 2», Анимация транслируется здесь, 
   * Это единственное место, где вы знаете, закончилась трансляция или нет.. postAction Никогда не создавать исключения, Добавьте сюда слой then Только для журналов устранения неполадок.. 
   */
  reportPlayback(playbackId, status, reason) {
    if (!playbackId) return;
    const body = reason ? { status, reason } : { status };
    void S.postAction(BASE + '/playback/' + encodeURIComponent(playbackId) + '/report', body).then((ok) => {
      if (!ok) console.warn('[dsh-pet] Квитанция о воспроизведении не доставлена pet=' + this.pet.id + ' id=' + playbackId + ' status=' + status);
    });
  }

  // Видимый прямоугольник для захвата: Возьмите экран, на котором находится домашнее животное, в качестве границы, Возвращает локальные координаты окна.; Возврат, если видимая область слишком мала null
  visibleClampRect() {
    // Сравните обе стороны, используя экранные координаты, Возвращаемый ограничивающий прямоугольник — это локальные координаты окна.. Вместо окружающего прямоугольника используйте экран, на котором находится питомец.: 
    // Последний содержит дырки, Если щелкнуть по нему, чтобы вырезать меню, оно расширится на область, не принадлежащую ни одному монитору.. 
    const area = S.resolveRect(WORK_AREAS, this.pos.x + this.halfW, this.pos.y + this.halfH);
    if (!area) return null;
    const winX = this.pos.x + VIEW.x - this.winOffset.x;
    const winY = this.pos.y + VIEW.y - this.winOffset.y;
    const winW = this.size + this.margin.l + this.margin.r;
    const winH = this.winH + this.margin.t + this.margin.b;
    const ax = area.x + VIEW.x;
    const ay = area.y + VIEW.y;
    const vx0 = Math.max(ax, winX);
    const vy0 = Math.max(ay, winY);
    const vx1 = Math.min(ax + area.width, winX + winW);
    const vy1 = Math.min(ay + area.height, winY + winH);
    const w = vx1 - vx0;
    const h = vy1 - vy0;
    if (w < 40 || h < 40) return null;
    return { x: vx0 - winX, y: vy0 - winY, w, h };
  }
}
