/**
 * Указатели и попадания: Нажмите 3/Переместить 2/Лифт, Нажмите 2, Синхронизация интерактивных областей и отчеты об аренде входных данных. 
 *
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * Побочные эффекты DOM События и IPC (setInteractive / syncInputBusy), Не трогайте конечные автоматы воспроизведения и движения.. 
 * @module dsh-pet/runtime/electron-helper/sprite-input
 */
'use strict';

Object.assign(PetSprite.prototype, {
  onPointerDown(e) {
    // Распознается только левая кнопка: Щелчок правой кнопкой мыши для принятия решения о перетаскивании будет конфликтовать с контекстным меню.
    if (e.button !== 0) return;
    // Занять замок: Пользователь щелкнул или перетащил этого питомца = Захват пользователя, Немедленно удалите стороннее оккупацию. Это единственное место«Сторона рендеринга → Хост 4»
    // отчет о блокировке——Хост не видит мышь, И замок в его руках (/lock/release Валера force Форма 2). 
    // Сначала разморозьте локально, а затем сообщите: Ожидание, пока листья начнут ходить взад и вперед, сделает домашних животных«Долго нажимали, прежде чем переместить», В этот момент frozen имеет значение true, что указывает на то, что этот выпуск должен быть успешным.. 
    if (this.frozen) {
      if (this.lockTimer !== null) {
        window.clearTimeout(this.lockTimer);
        this.lockTimer = null;
      }
      this.applyFreeze(false);
      S.postAction(BASE + '/lock/release?pet=' + encodeURIComponent(this.pet.id), { force: true }).then((ok) => {
        if (!ok) console.warn('[dsh-pet] Отчет о захвате пользователя не доставлен pet=' + this.pet.id);
      });
    }
    // Журнал скорости сканирования: stopThrow Прочтите раньше, В противном случае скорость полета будет потеряна.; Записывайте пока еще 0
    const grabState = this.throwState;
    console.log(
      '[dsh-pet] ' +
        new Date().toTimeString().slice(0, 8) +
        ' pet=' +
        this.pet.id +
        ' grab vx=' +
        (grabState ? Math.round(grabState.vx) : 0) +
        ' vy=' +
        (grabState ? Math.round(grabState.vy) : 0) +
        ' |v|=' +
        (grabState ? Math.round(Math.hypot(grabState.vx, grabState.vy)) : 0),
    );
    // Точки кликов: Срабатывает при нажатии (Выпустить без ожидания). Читать stopThrow Предыдущая скорость полета, Он взорвется, если достигнет стандарта. + Всплывающее окно; 
    // pressScoreFired Отметить это нажатие как сработавшее, свободен click Соответственно, бомба больше не повторится., Больше не воспроизводится обычная анимация щелчков. 2. 
    this.pressScoreFired = false;
    // Клавиши-модификаторы+Нажмите «Да».«Вызовите DSH»Сочетания клавиш: Не играйте в очки, Избегайте использования сочетаний клавиш для быстрого получения очков.
    if (grabState && !isOpenShortcut(e)) {
      const grabSpeed = Math.hypot(grabState.vx, grabState.vy);
      if (grabSpeed >= S.SCORE_MIN_SPEED) {
        this.pressScoreFired = true;
        console.log(
          '[dsh-pet] ' +
            new Date().toTimeString().slice(0, 8) +
            ' pet=' +
            this.pet.id +
            ' click-score speed=' +
            Math.round(grabSpeed) +
            ' size=' +
            this.size +
            ' -> +' +
            S.clickScore(grabSpeed, this.size),
        );
        S.spawnScoreBurst(e.clientX, e.clientY);
        S.mountScorePopup({
          x: e.clientX,
          y: e.clientY,
          score: S.clickScore(grabSpeed, this.size),
          speed: grabSpeed,
          size: this.pet.size,
        });
      }
    }
    this.stopThrow(); // Захват воздуха: Начать новое перетаскивание с текущей точки перетаскивания. (this.pos в реальном времени)
    this.stopDragFollow();
    this.stopMove();
    this.dragTrail = [];
    // Рогатка: Нажмите, чтобы отметить время, Сравнить при нажатии——интервал 2 = Расстояние между двумя нажатиями, Это не имеет никакого отношения к тому, сколько времени это заняло на этот раз., 
    // Ни то, ни другое 2«Необходимо вытащить»Очистка состояния или тайм-аута. 
    const pressNow = performance.now();
    const sling = pressNow - this.lastPressAt < S.SLINGSHOT_DOUBLE_MS;
    this.lastPressAt = sling ? 0 : pressNow; // Очистить при попадании, Не нажимайте три раза, чтобы воспроизвести дважды.
    this.hit.classList.add('dragging');
    // Закройте плавающую подсказку.: Во время перетаскивания указатель всегда находится внутри тела., Если вы не возьмете на себя инициативу получать уведомления, вы будете следить за своим питомцем. (Отпусти, а потом onPointerUp Сброс 3)
    this.setTip(false);
    this.stopMove();
    try {
      this.hit.setPointerCapture(e.pointerId);
    } catch {
      /* Игнорировать сбои захвата */
    }
    // Запишите координаты экрана указателя и положение окна питомца при нажатии.: Использовать все приращения screenX/Y Рассчитать 3——Координаты экрана не имеют ничего общего с положением окна, 
    // Не влияет покадровое перемещение окна (window.screenX будет лагать/кэш); Физический пиксель ÷scale Введите 2 CSS Отдел. 
    this.dragState = {
      active: true,
      dragging: false,
      sx: toLocal(e.screenX),
      sy: toLocal(e.screenY),
      petX: this.pos.x,
      petY: this.pos.y,
    };
    // Перетащите сигнал: Нижний канал основного процесса определяется курсором и прямоугольником окна., Окно больше тела; Питомец отстает от курсора во время перетаскивания, 
    // Курсор может выходить за пределы окна → Вернитесь к проникновению → Не получено pointermove/pointerup. Пожаловаться здесь«Я использую ввод». 
    this.syncInputBusy();
    // Рогатка: Добавьте одинаковое состояние перетаскивания к тому, будет ли на этот раз нарисован лук, и к центру питомца, когда он нажат.. помещается после отчета, чтобы избежать разбавления.
    // Защита исходного кода (для этого требуется busy необходимо сообщить сразу после установления статуса). 
    this.dragState.sling = sling;
    this.dragState.anchorX = this.pos.x + this.halfW;
    this.dragState.anchorY = this.pos.y + this.halfH;
  },

  onPointerMove(e) {
    const d = this.dragState;
    if (!d.active) return;
    // Приращение координат экрана для определения порога (clientX будет меняться при перемещении окна, Координаты экрана стабильны); ÷scale Введите 2 CSS Отдел
    const dx = toLocal(e.screenX) - d.sx;
    const dy = toLocal(e.screenY) - d.sy;
    if (!d.dragging) {
      if (Math.hypot(dx, dy) < S.DRAG_THRESHOLD) return;
      d.dragging = true;
      // спать: Следуйте за позицией как обычно, Но анимация перетаскивания не изменилась——Весь цикл позы сна возвращается в конечный автомат сна., Если вытолкнешь его, то не сможешь вернуться.. 
      if (this.animations.drag.length && !this.sleeping) {
        this.playOnce(S.pick(this.animations.drag));
      }
      this.syncInputBusy(); // Перетаскивание установлено.: Основной процесс закрывает канал (См. inputBusy)
    }
    // Запись траектории указателя (screenX/Y Выборка, Стабильная скорость; Для оценки начальной скорости 2; ÷scale Введите 2 CSS Отдел)
    const now = performance.now();
    this.dragTrail.push({ t: now, x: toLocal(e.screenX), y: toLocal(e.screenY) });
    this.dragTrail = S.trimTrail(this.dragTrail, now);
    // пружинная цель = Положение питомца при нажатии + Шаг указателя экрана (Независимо от того, как перемещается окно, координаты не будут затронуты.), автор rAF Кадр за кадром догоняем
    this.dragTarget = { x: d.petX + dx, y: d.petY + dy };
    this.startDragFollow();
  },

  onPointerUp(e) {
    const d = this.dragState;
    const wasDragging = d.dragging;
    d.active = false;
    d.dragging = false;
    this.hit.classList.remove('dragging');
    this.stopDragFollow(); // Следование пружине немедленно прекращается (Замораживание позиции в реальном времени this.pos)
    this.syncInputBusy(); // Конец перетаскивания: Вернуться к нормальному суждению (Идемпотент, Если не перетаскивать, отрегулируйте его еще раз, и он не будет отправлен. IPC)
    // Запрос на сброс: Нажмите 2/Свернуть при перетаскивании, Восстановление, когда указатель все еще находится в области попадания.. Использовать hitRect вместо getBoundingClientRect
    // ——Зона попадания — это авторитетная геометрия в координатах окна., и onMouseMove Гомология. должен остаться syncInputBusy() После: 
    // Защита исходного кода сканирует только начало этой функции. 400 Звонок с сообщением о поиске символов, Вставка спереди вытеснит отчет из окна. 
    if (e && Number.isFinite(e.clientX)) {
      const r = this.hitRect;
      const px = e.clientX - this.winOffset.x;
      const py = e.clientY - this.winOffset.y;
      // Сначала нажмите позицию отпускания, чтобы обновить курсор, а затем установите позицию/показать, В противном случае будет воспроизведена позиция до перетаскивания. (с помощью браузера placeTip Та же обработка)
      this.tipCursor = {
        x: this.pos.x - this.winOffset.x + e.clientX,
        y: this.pos.y - this.winOffset.y + e.clientY,
      };
      this.setTip(px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h);
    }
    if (wasDragging) {
      this.justDragged = true;
      setTimeout(() => {
        this.justDragged = false;
      }, 100);
      if (e && Number.isFinite(e.screenX)) {
        // Исходные входные трассировки (Для устранения неполадок на реальном компьютере: Проверьте, соответствуют ли координаты экрана указателя смещению окна., Если DPI Проблема с масштабированием)
        window.__dshPetDebug.lastDragRaw = {
          petX: d.petX,
          petY: d.petY,
          sxDown: d.sx,
          syDown: d.sy,
          xUp: e.screenX,
          yUp: e.screenY,
        };
      }
      // Перетащите и отпустите: Цикл восстановления неконечного рабочего состояния, В противном случае возврат idle. Обязательно 4 playOnce: switchTo(idle,false)
      // Уилл loop Воспроизвести, ended Никогда не запускать, Случайная цепочка никогда не вернется. 
      // спать: Во время перетаскивания анимация не менялась, Фототрансляция позы во время сна, Здесь нет ответа idle, В противном случае положение для сна будет выдвинуто.. 
      if (!this.sleeping && !this.resumeWorkStatusAnim()) {
        if (this.animations.idle.length) this.playOnce(S.pick(this.animations.idle, this.anim));
      }
      // Освободите положение = Верхний левый угол фактической ограничивающей рамки за пружиной. (не является целью указателя: Точка приземления должна соответствовать фактическому положению питомца при отставании.)
      const px = this.pos.x;
      const py = this.pos.y;
      if (d.sling) {
        // Рогатка: Сила 2 = Расстояние прорисовки (Не имеет ничего общего со скоростью рук.), направление = Противоположное направление вытягивания; Вектор притяжения рассчитывается с использованием фактического центра питомца.
        //  (Пружина имеет гистерезис., Пользователь видит, насколько далеко вытянут питомец.). После этого он такой же, как тот, который выбрасывают startThrow. 
        const pullX = px + this.halfW - d.anchorX;
        const pullY = py + this.halfH - d.anchorY;
        const dist = Math.hypot(pullX, pullY);
        const rawPower = S.slingshotPower(dist, this.size);
        const v = S.slingshotVelocity(S.pullAngle(pullX, pullY), rawPower, this.physics.throwPower);
        this.dragTrail = [];
        console.log(
          '[dsh-pet] ' +
            new Date().toTimeString().slice(0, 8) +
            ' pet=' +
            this.pet.id +
            ' sling dist=' +
            Math.round(dist) +
            ' power=' +
            rawPower.toFixed(2) +
            ' vx=' +
            Math.round(v.vx) +
            ' vy=' +
            Math.round(v.vy),
        );
        this.startThrow(px, py, v.vx, v.vy);
      } else {
        // Оценка начальной скорости: Бросайте достаточно быстро, В противном случае оставьте его там, где он есть.
        const vel = S.estimateReleaseVelocity(this.dragTrail, performance.now(), this.physics);
        this.dragTrail = [];
        if (vel) {
          console.log(
            '[dsh-pet] ' +
              new Date().toTimeString().slice(0, 8) +
              ' pet=' +
              this.pet.id +
              ' release vx=' +
              Math.round(vel.vx) +
              ' vy=' +
              Math.round(vel.vy) +
              ' |v|=' +
              Math.round(Math.hypot(vel.vx, vel.vy)),
          );
          this.startThrow(px, py, vel.vx, vel.vy);
        } else {
          // customPos Семантика = Коэффициент центра домашних животных (position() Использовать rx*W - halfW Восстановить левый верхний угол.), Освобождение и безграничный захват.
          this.customPos = { rx: (px + this.halfW) / VIEW.w, ry: (py + this.halfH) / VIEW.h };
          this.position();
          // Конечное положение окна после освобождения: Утверждение о дыме«Освобождение без смещения»Использовать
          window.__dshPetDebug.lastDragRelease = { x: this.pos.x, y: this.pos.y };
        }
      }
    }
  },

  /**
   * Должно ли это окно оставаться интерактивным (= Я использую ввод с помощью мыши в этом окне). 
   *
   * Источник перетаскивается / Открыто контекстное меню / Открыто всплывающее окно беседы или списка дел (плюс доступный остаток, Рабочие и речевые пузыри): Все они управляются событиями мыши на уровне окна., 
   * Окно разбивается, как только оно возвращается к проникающей цепочке ввода. (Перетащите, чтобы заморозить, Даже если отпустить, никто не ответит. pointerup). 
   * Это частная информация, касающаяся рендеринга., Невозможно определить основной процесс; Также сообщите об управляющем прямоугольнике, Меню/Проникновение продолжается за пределами окна чата. 
   */
  inputBusy() {
    // Кликабельные пузырьки (Перелистывание страницы баланса, Сеанс прыжка в рабочий пузырь, Лопните речевой пузырь 2)Тот же источник: Они растут на окне, По уровню окна click триггер, 
    // Но он висит на границе области нормального проникновения, Просто нужно одолжить busy + Управляйте прямоугольником, чтобы обвести их. 
    return (
      this.dragState.active ||
      this.menuOpen ||
      this.chatOpen ||
      this.todoOpen ||
      this.noteOpen ||
      this.balanceClickable() ||
      this.workClickable() ||
      this.whisperClickable()
    );
  },

  /** Сколько страниц в настоящее время содержит пузырь баланса-: Правила принадлежат общему слою (Тот же источник, что и содержимое каждой страницы), Добавляйте сюда только«Результата пока нет секрет»Валера 160.  */
  balancePageCount() {
    const s = this.balanceState;
    return s ? S.balancePageCount(s) : 1;
  },

  /** Можно ли в данный момент нажать на пузырь баланса для переключения страниц: Страниц больше, чем 1 и появляется пузырь.  */
  balanceClickable() {
    if (!this.bubbleOn || this.balanceWrap) return false;
    return this.balancePageCount() > 1;
  },

  /** Можно ли в данный момент нажать на значок работы-: Он занимает пузырьковый слот., и получил сеанс с возможностью прыжка.  */
  workClickable() {
    return this.bubbleSlot === 'work' && !!this.workSessionId;
  },

  /**
   * Можно ли в данный момент нажать на облачко с текстом-: Он занимает пузырьковый слот и имеет контент., Нажмите, чтобы открыть доступ. 
   *
   * Панель (Сделать / Примечания Размещение)Не нажимайте, когда занимаете слот.: bubbleSlot Продвижение в ветке панели return, 
   * Оставьте последний шанс 'whisper', Если не устранить, то«Панель щелчка»как«Тыкай в сломанные мысли». 
   */
  whisperClickable() {
    if (this.todoOpen || this.noteOpen) return false;
    return this.bubbleSlot === 'whisper' && !!this.whisperView;
  },

  /**
   * Сообщить один раз«Должны ли мы оставить это интерактивным-». Здесь находятся все точки изменения статуса. (Идемпотент, Значение не изменилось и не будет выдано. IPC). 
   * и setInteractive разделение труда: Последний выражает, находится ли курсор на теле или нет., Этот метод показывает, использую ли я ввод (Более высокий приоритет). 
   */
  syncInputBusy() {
    this.syncInputRegions();
    const busy = this.inputBusy();
    if (busy === this._inputBusy) return;
    this._inputBusy = busy;
    window.__dshPetDebug.inputBusy = busy;
    if (window.petBridge) window.petBridge.setInputBusy(busy);
  },

  syncInputRegions() {
    if (!window.petBridge || !window.petBridge.setInputRegions) return;
    const rects = [];
    // Контрольный прямоугольник = Область, в которой основному процессу разрешено получать клики, Продолжайте проникать за пределы прямоугольника.. В области баланса висит интерактивный пузырь баланса., Если вы не зарегистрируетесь, вы не сможете нажать.. 
    const controls = [
      ...document.querySelectorAll(
        '.dsh-pet-menu-column, .dsh-pet-chat, .dsh-pet-todo, .dsh-pet-note, .pet-bubble.is-clickable',
      ),
    ];
    for (const el of this.inputRegionElements) {
      if (!controls.includes(el)) {
        this.inputRegionResize.unobserve(el);
        this.inputRegionElements.delete(el);
      }
    }
    for (const el of controls) {
      if (!this.inputRegionElements.has(el)) {
        this.inputRegionElements.add(el);
        this.inputRegionResize.observe(el);
      }
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.push({ x: toScreen(r.x), y: toScreen(r.y), width: toScreen(r.width), height: toScreen(r.height) });
      }
    }
    const input = { dragging: this.dragState.active, rects };
    const key = JSON.stringify(input);
    if (key === this._inputRegions) return;
    this._inputRegions = key;
    window.petBridge.setInputRegions(input);
  },

  setInteractive(flag) {
    const next = !!flag;
    if (next === this._interactive) return; // Отправляется только при изменении статуса IPC, Избегайте покадрового обновления экрана
    this._interactive = next;
    window.__dshPetDebug.interactive = next;
    if (window.petBridge) window.petBridge.setInteractive(next);
  },

  /**
   * Показать и скрыть плавающие подсказки. 
   *
   * автор onMouseMove Валера«Находится ли курсор в области попадания тела-»драйвер, вместо pointerenter/leave: Проникновение всего окна за пределы тела, 
   * Когда курсор покидает тело pointerleave не подлежит распространению, Подсказка останется на экране.; Существует только один калибр, если геометрическое определение и переворот проникновения имеют одно и то же происхождение.. 
   */
  onMouseMove(e) {
    // Все клавиши были отпущены в состоянии перетаскивания: Описание pointerup/pointercancel/lostpointercapture Все потеряно, 
    // Нажмите и отпустите на месте, чтобы закончить., Иначе dragState.active и inputBusy навсегда true (Проникновение никогда не восстанавливается). 
    if (this.dragState.active && e.buttons === 0) {
      this.onPointerUp(e);
      return;
    }
    // Окно перетаскивания кадр за кадром следует за курсором., Указатель имеет дрожание на уровне кадра относительно окна.——Принудительно оставаться интерактивным, Никогда не переворачивайте (При перевороте перетаскивание прекращается.)
    if (this.dragState.active) {
      this.setInteractive(true);
      return;
    }
    // Меню, вызываемое правой кнопкой мыши/Всплывающее диалоговое окно/Сделать/Откроется панель заметок: Все окно остается интерактивным, Восстановление определения зоны попадания после выключения
    if (this.menuOpen || this.chatOpen || this.todoOpen || this.noteOpen) {
      this.syncInputRegions(); // Каскадное меню увеличивает и уменьшает панели при наведении, Своевременно обновляйте занимаемую площадь
      this.setInteractive(true);
      this.setTip(false); // Меню/Предложение уступить дорогу во всплывающем окне, Не конкурируйте с плавающим слоем за внимание
      return;
    }
    const r = this.hitRect;
    // forwarded Координаты события принимают окно за начало координат; Преобразовать в sprite Координаты необходимо вычесть из смещения тела внутри окна.. Возврат к выводу координат на экране при возникновении исключения: 
    // ÷scale а затем вычтите начало координат экрана окна, которое является координатами внутри окна. (hitRect/pos Оба CSS Отдел). 
    const wx = Number.isFinite(e.clientX) ? e.clientX : toLocal(e.screenX) - (this.pos.x + VIEW.x - this.winOffset.x);
    const wy = Number.isFinite(e.clientY) ? e.clientY : toLocal(e.screenY) - (this.pos.y + VIEW.y - this.winOffset.y);
    const px = wx - this.winOffset.x;
    const py = wy - this.winOffset.y;
    const inBody = px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
    // Сочетания клавиш и перетаскивание доступны только в"Курсор на теле Действует, когда"Валера 161, и подсказки/Проникнуть в тот же источник, Избегайте другого набора решений
    this.hoverBody = inBody;
    // Курсор сохраняет координаты области просмотра. 2 (Начало окна + Координаты в окне): Курсор не будет смещаться при перемещении окна вместе с питомцем.. должен быть в setTip раньше
    // Обновление 2——setTip будет отображаться сразу, как только станет видимым или скрытым., Следующий шаг будет использовать последнюю позицию курсора.. 
    if (inBody) this.tipCursor = { x: this.pos.x - this.winOffset.x + wx, y: this.pos.y - this.winOffset.y + wy };
    this.setInteractive(inBody);
    // Суспензия быстрого и интерактивного определения гомологии (то же самое inBody): Появляются в теле, ВыйтиСвернуть
    this.setTip(inBody);
    // Следовать за курсором: Курсор, зависящий от позиции, Меняйте положение каждый раз при движении. (setTip Рендеринг только при изменении видимости)
    if (this.tipOn) this.renderTip();
  },

  onClick(e) {
    const d = this.dragState;
    if (d.active || d.dragging || this.justDragged) return;
    // Ctrl (macOS для Возвращается, когда Cmd)+ Щелкните левой кнопкой мыши = Вызовите DSH: То же действие, что и для первого пункта меню., Просто сочетания клавиш——
    // Не воспроизводить анимацию кликов, также не участвует в начислении баллов, избегать«Прикоснитесь к своему питомцу»становится«Открыть окно». 
    if (isOpenShortcut(e)) {
      this.stopThrow();
      this.stopMove();
      // Та же отправка, что и первый пункт в меню: Форма рабочего стола выполняет обратный вызов в главное окно хоста, Откройте аутентифицированный адрес в других формах. 
      if (S.chooseOpenAction(OPEN_TARGET) === 'reveal') {
        if (window.petBridge) window.petBridge.focusDshHost(config.revealScheme);
      } else if (window.petBridge) window.petBridge.openDshSite(ORIGIN);
      return;
    }
    // Решение по баллам вынесено onPointerDown (Нажмите для запуска)Завершено: После срабатывания просто остановитесь., Больше не воспроизводится обычная анимация щелчков.
    if (this.pressScoreFired) {
      this.pressScoreFired = false;
      this.stopThrow();
      this.stopMove();
      return;
    }
    this.stopThrow(); // Нажмите на летающего питомца. = Стоп и стоп (Повтор нажмите, чтобы ответить)
    this.stopMove();
    // спать: Нажмите, чтобы проснуться. Сжатие и звуковые эффекты как обычно (Чувствую себя как обычно), Но анимация отклика на нажатие не воспроизводится——
    // Производительность будильника определяется выражением /wake записано обратно sleep Драйвер листьев (end Воспроизвести еще раз, Возврат к случайной цепочке после трансляции). 
    // Здесь нажмите непосредственно на текущий кадр переднего плана.: Обычно полагаются на pendingSquash Ожидание появления новой анимации, На этой дороге нет смены источника. 
    if (this.sleeping) {
      playClickSound();
      const front = this.front === 0 ? this.videoA : this.videoB;
      if (front) this.startSquash(front);
      this.postSleepAction('wake');
      // Нажал при переходе в режим засыпания: На этот раз оно будет недействительным, если вы заснете, Нажмите обычный щелчок, чтобы воспроизвести анимацию ответа.——«Вставай»Эта часть больше не будет транслироваться. 
      // Сначала очистите статус локально: Когда листья вернутся setSleep Причина встречи«Я сначала не спал»Вернуться напрямую, Невозможно вставить абзац. end. 
      if (this.sleepPhase === 'start') {
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        if (this.animations.clicks.length) this.playOnce(S.pick(this.animations.clicks));
      }
      return;
    }
    // Звук щелчка находится в том же положении, что и браузер.: поставить«Очки, срабатывающие при нажатии»после раннего ухода, Прежде чем нажать на оценку анимации
    playClickSound();
    if (!this.animations.clicks.length) return;
    this.pendingSquash = true; // Подождите, пока новая анимация щелчка не переключится на передний план. Q бомба (Нажмите новый первый кадр, Совместимо с браузером)
    this.playOnce(S.pick(this.animations.clicks));
  },

  // Меню, вызываемое правой кнопкой мыши (Унифицируйте самостоятельно нарисованные компоненты: Деревья и изображения взяты из Та же копия shared-core Валера 162 menu модуль)
  // Меню/Видимый прямоугольник всплывающего окна (Локальные координаты окна)= Валера 143 ∩ рабочая область: Поле расширения выходит за пределы экрана, когда питомец приближается к краю, Исправлено позиционирование внутри окна.
  // Меню перейдет в ту часть, которая отрезана экраном. Ограничьте меню этим прямоугольником, чтобы отобразить его полностью, Отсутствие движения окон и домашних животных.; 
  // Дегенерация (Область обзора слишком мала/Все окно отображается на экране)Возврат null, Звонящий нажимает на окно просмотра, чтобы узнать. 
});

Object.assign(PetSprite.prototype, {
  /**
   * Перетащите через зону попадания.: Обрабатывает только перетаскивание файлов. 
   * Обязательно 3 preventDefault, В противном случае окно откроет этот файл как навигацию. (Страница заменяется напрямую). 
   */
  onDragOverImage(e) {
    if (!S.dragHasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  },

  /** Отпусти 2: Первая картинка напрямую открывает диалог и висит как картинка для отправки.; Если это не картинка, просто сделай вид, что этого не было..  */
  onDropImage(e) {
    const file = S.firstImageFile(e.dataTransfer);
    if (!file) return;
    e.preventDefault();
    this.showChatFromMenu(file);
  },

  /** Сочетания клавиш при наведении: Нажмите и удерживайте M говори, L Начать разговор, S Скриншот, Z Переключиться в режим сна/просыпайся 3, D Переключитесь, чтобы сделать, 1-4 Изменить положение отображения 2.  */
  onHotkey(e) {
    // Нажмите и удерживайте, чтобы говорить первым.: Он хочет съесть автоповтор во время удержания, Еще один шаг, и оно исчезнет с поля ввода.
    if (this.hearHold.onKeyDown(e)) {
      e.preventDefault();
      return;
    }
    if (!this.hoverBody) return;
    const display = S.displayOfHotkey(e);
    if (display) {
      e.preventDefault();
      this.setPetDisplay(display);
      return;
    }
    if (S.isChatHotkey(e)) {
      e.preventDefault();
      this.showChatFromMenu();
      return;
    }
    if (S.isCaptureHotkey(e)) {
      e.preventDefault();
      this.screenshotFromShortcut();
      return;
    }
    if (S.isTodoHotkey(e)) {
      e.preventDefault();
      this.toggleTodo();
      return;
    }
    if (S.isNoteHotkey(e)) {
      e.preventDefault();
      this.toggleNote();
      return;
    }
    // спать: Та же семантика переключения, что и в браузере; Вся запись недействительна, если в ней нет анимации сна. (тоже не отображается в меню)
    if (S.isSleepHotkey(e) && Array.isArray(this.animations.sleep) && this.animations.sleep.length > 0) {
      e.preventDefault();
      this.postSleepAction(this.sleeping ? 'wake' : 'sleep');
    }
  },

  /** Отпусти 2: Конец Запись«Нажмите и удерживайте, чтобы говорить»Валера 163 (Ничего не делать, пока нажата кнопка).  */
  onHotkeyUp(e) {
    this.hearHold.onKeyUp(e);
  },
});
