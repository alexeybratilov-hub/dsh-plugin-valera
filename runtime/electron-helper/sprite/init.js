/**
 * Инициализация фазы сборки: DOM Скелет, Привязка событий, Начальные значения каждой панели и драйвера, Подписка на межоконные коллизии. 
 *
 * Только 5 constructor Звонили один раз; Поведение во время выполнения sprite-playback / sprite-motion / sprite-input. 
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * @module dsh-pet/runtime/electron-helper/sprite-init
 */
'use strict';

Object.assign(PetSprite.prototype, {
  initPlayback(pet) {
    // Пул анимации и веса вводятся путем ввода из слоя выравнивания. (renderer Валера S.flattenConfigPets), Отсутствует запись animations Это означает, что конфигурация неполная.: 
    // Обязательно сообщите об ошибке красная полоса boot и 6 5s Попробуйте еще раз 4, Никогда не возвращайтесь к неопределенному глобальному значению. (Это станет просто предложением ReferenceError). 
    if (!pet.animations) throw new Error('Пропали домашние животные animations раздел: ' + String(pet.id ?? ''));
    this.animations = pet.animations;
    this.weights = pet.animationWeights;
    this.front = 0; // 0 = A, 1 = B
    this.pending = null;
    this.gen = 0;
    this.anim = this.animations.idle[0] ?? '';
    this.once = true;
    // Квитанция о воспроизведении: Сторонний номер по запросу, воспроизводимый в данный момент. (null = Анимация собственной трансляции, Не сообщать). Одно поле потому, что
    // Невозможно освободить название анимации.«Стоит ли сообщать об этом абзаце-»——Меню по запросу и третьих лиц /anim Может воспроизводить одноименную анимацию.. 
    this.playback = null;
    // Идите навстречу accessor: Назначение означает пометку живых грязных. Запись непосредственно на этапе инициализации. `_facing`, Избегайте запуска отчетов до того, как будут готовы другие поля.. 
    this._facing = 'left';
    this.poseTimer = null; // Таймер регулирования для прямых репортажей (См. markPoseDirty)
  },

  /** Перетащите / Бросок / Переместить 2 / Дескриптор и статус вытянутого кадра; stop Раньше был только один экземпляр.  */
  initMotion() {
    // Взаимодействие 2/Переместить 2
    this.dragState = { active: false, dragging: false, sx: 0, sy: 0, petX: 0, petY: 0 };
    this.justDragged = false;
    // Последнее нажатие (0 = Еще не вспомнил): Рогатка оценивается по тому, сколько времени проходит между двумя нажатиями., не имеет никакого отношения ко времени релиза.. 
    this.lastPressAt = 0;
    this._interactive = null; // Сообщено об интерактивном статусе (setInteractive Дерез)
    this._inputBusy = null; // Сообщено"Использование ввода"Статус 2 (syncInputBusy Дерез)
    // Физика перетаскивания (Чистый расчет в shared): Пружина следует за верхним левым углом ограничивающей рамки., Отпустите рычаг и следуйте по траектории указателя, чтобы оценить скорость. → Бросок
    this.dragTrail = []; // Выборка траектории указателя (screenX/Y + performance.now(), Для оценки начальной скорости 2)
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
    this.dragFollow = null; // весна следует rAF handle
    this.dragFollowToken = 0;
    this.throwRef = null; // Бросок rAF handle
    this.throwToken = 0;
    // Команда позиционирования следующая rAF (spring и line поделился): Отдельно от перетаскивания рук——У этой строки есть конец, Схождение или точка должны замыкаться самостоятельно. 
    this.posFollow = null;
    this.posFollowToken = 0;
    this.space = null; // Пространство (экран за экраном AABB)кэш; Отображение меняется на relayout() Очистить и перестроить
    // Q Выдавливание пули (Нажмите, чтобы ответить / Бросить на землю): rAF + Метка ожидания (Подождите, пока новая анимация не выйдет на первый план, прежде чем нажимать ее., Нажмите новый первый кадр)
    this.squashRef = null;
    this.squashToken = 0;
    this.pendingSquash = false;
    // наклон полета: Текущий угол, Вернуться к нормальной жизни rAF и номер поколения (Взлет 2/При остановке +1, Поздний кадр отброшен)
    this.tiltDeg = 0;
    this.tiltRef = null;
    this.tiltToken = 0;
    this.tiltLast = 0;
    this._interactive = null; // Текущий интерактивный статус (null=Не определился; Выдается только при изменении IPC, Избегайте покадрового обновления экрана)
    this.moveRef = null;
    this.moveToken = 0;
    this.pendingMove = null;
    this.customPos = null; // Положение в сеансе после перетаскивания ({rx, ry} Пропорция); restart Назад в угол
    // Последняя клавиша открытия окна, переданная основному процессу (См. shared Валера windowFitKey): Если положение остается неизменным, нет необходимости перемещать окно., 
    // В противном случае система перевернется. backing scale вызвано resize сформирует самовозбуждающийся цикл с исходной повторной передачей. (issue #403)
    this._lastFitKey = null;
  },

  /** Меню, Пузыри, Советы, Баланс, Мысли, Рабочий статус, Переключение статуса блокировки занятий и всплывающего диалогового окна.  */
  initPanels() {
    // Сторонние пункты меню (/state Валера sections.menu Снимок): Вход в меню только при щелчке правой кнопкой мыши, не участвует в рендеринге. 
    this.menuItems = [];
    // Меню, вызываемое правой кнопкой мыши (Унифицируйте самостоятельно нарисованные компоненты, Оба конца имеют одно и то же: дерево+Рендеринг из shared-core)
    this.menuOpen = false; // Принудительно сделать все окно интерактивным, когда меню открыто. (Меню при наведении не вызывает переворот проникновения)
    this.menuPending = false; // Извлечение каталога поставщика услуг баланса и подготовка к открытию меню (Не допускайте двойного щелчка правой кнопкой, чтобы сложить два)
    this.menuClose = null; // текущего меню close() (Крепление при открытии, После закрытия оставить пустым)
    // Пузырь баланса
    this.bubbleOn = false;
    this.bubbleTimer = null;
    // Плавающая подсказка (Заменить родной title): Показать скрытое + Последняя позиция курсора (Координаты области просмотра, См. renderTip)
    this.tipOn = false;
    this.tipCursor = null;
    this.balanceView = null;
    this.balanceWrap = false; // true = Текущий баланс недоступен.«Текстовое описание» (Несколько строк, Требуется вариант новой строки)
    this.balanceState = null; // Последние показания баланса (В развернутом состоянии рассчитываются сведения об окне и его использование по страницам.; balanceView — это просто закрытая строка)
    this.balanceViewIndex = 0; // Текущая страница: Нажмите, чтобы вырезать следующую страницу. (windows закрывается / Подробности окна / Дозировка, Если хватит, то только третья страница Страница; custom Да 3 views.length Валера 156)
    this.balanceFadeTimer = null; // Развернуть/Свернуть ожидание исчезновения (250ms перед изменением содержимого, Избегайте резких сокращений)
    // Пузырь окружающей среды (Проверить погоду): чтение, Открытие и собственный таймер (Доступно для баланса bubbleTimer очистят друг друга)
    this.envState = null;
    this.envOn = false;
    this.envTimer = null;
    this.prevTick = 0;
    // говори (Мысли/Командный пузырь/Ответ на диалог): Текст и изображения одинаково опрашиваются контейнером /state После классики showWhisper Отправить 4. 
    this.whisperOn = false;
    this.whisperTimer = null;
    this.bubbleChunkTimer = null;
    this.bubbleChunkToken = 0;
    this.whisperView = null;
    this.whisperText = '';
    // Свернуть план: Ожидание времени во время композиции, Оставить хвост после посева (Конечный автомат находится в режиме shared/bubble-hold, Та же копия, что и браузер)
    this.whisperHold = S.BUBBLE_HOLD_IDLE;
    // Название изображения клавиша (Конфигурация memes Валера 157; whisperImageEnabled При включении host Случайно нарисовано 2, Содержит текст)
    this.whisperImage = '';
    // Адрес изображения (и whisperImage Выберите один из двух 2): Эти две формы различаются именами полей., Без обнюхивания. 
    this.whisperUrl = '';
    // Связь с рабочим статусом: Шаг опроса контейнера в секунду workTick → Этот питомец воспроизводит анимацию и пузыри в зависимости от шестерни., Полный иммунитет, если он не включен. 
    // Пузырьковый приоритет одного слота: Последняя миссия > whisper > balance > Нефинальные задачи (См. renderBubble). 
    this.workOn = false;
    this.workTimer = null;
    this.workText = null;
    this.workState = null; // Последний рабочий статус (Взаимодействие/Используется для восстановления цикла переключения передач после воспроизведения анимации события.)
    this.workSessionId = null; // Сеанс, которому принадлежит текущий отображаемый элемент: На рабочие пузырьки можно нажимать только в том случае, если они имеют ценность. (Нажмите, чтобы перепрыгнуть)
    this.bubbleSlot = 'none'; // Отображаемый в данный момент пузырьковый слот (renderBubble напиши): При обработке кликов различают перелистывание страниц и переход между сеансами.
    this.prevWorkState = null; // Предыдущий статус (Пузыри загораются только при изменении состояния./Закрыть 3)
    this.prevWorkTick = 0;
    // Занять замок: frozen = в настоящее время занят третьей стороной; lockTimer Нажмите на листья expiresAt Разблокируйте его самостоятельно
    //  (Срок действия на стороне хоста отложен., Не могу нажать«Блокировка исчезла»). 
    this.frozen = false;
    this.lockTimer = null;
    // спать: sleeping = Сейчас сплю (В том числе«Вставай»Этот переход), sleepSet = Трехсегментное имя, выбранное хостом, 
    // sleepPhase = Текущий сегмент (start / loop / end). Этап состоит из handleEnded Продвинутый——Только сторона рендеринга знает, когда воспроизводится видео.. 
    this.sleeping = false;
    this.sleepSet = null;
    this.sleepPhase = null;
    // Всплывающее диалоговое окно: Текущий дескриптор монтирования (close / startHear / stopHear)+ Открыть тег. chatOpen — проникновение в охрану.——
    // Всплывающее окно находится внутри окна. Все окно остается интерактивным во время DOM, Валера 158, В противном случае курсор будет перемещен в поле ввода. onMouseMove Вернитесь к проникновению, Все клики передаются прозрачно. 
    this.chatMount = null;
    this.chatOpen = false;
    // Сочетания клавиш«Нажмите и удерживайте M говори»: Нажмите, чтобы начать запись., Отпусти и закончи.. Конечный автомат находится в режиме shared (Автоматический повтор и расфокусировка должны быть заблокированы.), 
    // Этот пример отвечает только за отправку двух событий клавиатуры такими, какие они есть., Действие возлагается на menu Валера startHearChat / stopHearChat. 
    // Двое ворот: Мышь на домашнем животном, или курсор все еще находится во всплывающем окне питомца——Как только всплывающее окно открывается, фокус оказывается на поле ввода., 
    // Это было именно то время, когда мне больше всего хотелось держаться и говорить. (Примите решение не смотреть в фокус, Запись начата пользователем chat/dom Поместите поле ввода blur падение 2). 
    this.hearHold = S.createHearHold({
      isArmed: () =>
        Boolean(this.hoverBody) || Boolean(this.chatMount && this.chatMount.el.contains(document.activeElement)),
      onPress: () => this.startHearChat(),
      onRelease: () => this.stopHearChat(),
    });
    // Панель дел: Тот же набор пробивания защиты, что и во всплывающем окне диалога. (Панель также находится внутри окна DOM, и больше диалогового окна). 
    // todoPanel — дескриптор панели. (Займите место для пузырьков, Узел подключен this.bubble внутри), todoOpen — проникающий защитный знак.. 
    this.todoPanel = null;
    this.todoOpen = false;
    // Панель примечаний: Тот же набор. Две панели являются взаимоисключающими. (Включите одно и выключите другое), Избегайте сражений друг с другом в одном слоте.. 
    this.notePanel = null;
    this.noteOpen = false;
  },

  /** сборка DOM и поместите первую позицию кадра в окно; Все значения макета берутся из расчета выше geometry.  */
  buildDom() {
    // DOM: sprite помещен в окно (winOffset.x, winOffset.y); Питомец"Местоположение 2"= sprite Местоположение 2, Окно расширяется с запасом. 
    // Начальное значение равно марже, После того, как окно снова прижато к рабочему пространству системой, fitWindow Кадровое изменение смещения на большее. 
    this.el = document.createElement('div');
    this.el.className = 'pet-sprite';
    this.el.style.left = this.winOffset.x + 'px';
    this.el.style.top = this.winOffset.y + 'px';
    this.el.style.setProperty('--pet-size', this.size + 'px');
    // Размер шрифта (Конфигурация font): Рассчитайте окончательный результат, исходя из размера этого питомца px инъекция, Пузыри и подсказки CSS Прочитайте эти две переменные
    const fontPx = S.resolveFontPx(this.font, this.size);
    const replySize = Number(this.pet?.replySize);
    const replyPx = S.resolveFontPx(this.font, Number.isFinite(replySize) && replySize >= 120 && replySize <= 1000 ? replySize : 460);
    this.el.style.setProperty('--dsh-pet-font-bubble', fontPx.bubble + 'px');
    this.el.style.setProperty('--dsh-pet-font-whisper', replyPx.bubble + 'px');
    this.el.style.setProperty('--dsh-pet-font-tip', fontPx.tip + 'px');
    const stage = document.createElement('div');
    stage.className = 'pet-stage';
    // Постоянное смещение: Не отменяется даже во время перетаскивания., В противном случае видео подпрыгнет вверх относительно курсора., Полное смещение точки захвата bottomPad. 
    stage.style.transform = 'translateY(' + this.bottomPad + 'px)';
    const packId = this.pet.id === 'main' && typeof config !== 'undefined' && config && config.skinPack ? String(config.skinPack) : 'jonnycapybara';
    const preset = this.pet.id === 'main' && typeof config !== 'undefined' && config && config.avatarPreset ? String(config.avatarPreset) : 'sticker-20';
    this.visualBaseUrl = BASE + '/skin-image?pack=' + encodeURIComponent(packId) + '&skin=' + encodeURIComponent(preset);
    this.visual = document.createElement('img');
    this.visual.className = 'pet-visual';
    this.visual.alt = '';
    this.visual.draggable = false;
    this.visual.src = this.visualBaseUrl;
    this.visualTimer = null;
    this.visualToken = 0;
    this.videoA = document.createElement('video');
    this.videoA.className = 'pet-video is-front';
    this.videoB = document.createElement('video');
    this.videoB.className = 'pet-video';
    for (const v of [this.videoA, this.videoB]) {
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      v.style.opacity = '0';
    }
    this.hit = document.createElement('div');
    this.hit.className = 'pet-hit';
    this.hit.style.left = (S.HIT_BOX.x0 / 640) * 100 + '%';
    this.hit.style.top = (S.HIT_BOX.y0 / 360) * 100 + '%';
    this.hit.style.width = ((S.HIT_BOX.x1 - S.HIT_BOX.x0) / 640) * 100 + '%';
    this.hit.style.height = ((S.HIT_BOX.y1 - S.HIT_BOX.y0) / 360) * 100 + '%';
    // Слой совпадений зависает aria-label: родной title заменен самозакрашенным плавающим слоем., Но имя доступа не может быть впоследствии потеряно.
    this.hit.setAttribute('aria-label', this.pet.name);
    this.bubble = document.createElement('div');
    this.bubble.className = 'pet-bubble';
    // Нажмите на кружок, чтобы перенаправить трафик в соответствии с текущим слотом.: Лопните речевой пузырь 2, Сеанс прыжка в рабочий пузырь, Вырезанная страница баланса. Проглотите событие на месте, Не попадайте в слой удара по телу ниже. Абсолютно позиционированный плавающий слой внутри. 
    this.bubble.addEventListener('click', (e) => {
      if (this.whisperClickable()) {
        e.stopPropagation();
        e.preventDefault();
        this.popWhisper();
        return;
      }
      if (this.workClickable()) {
        e.stopPropagation();
        e.preventDefault();
        this.openWorkSession();
        return;
      }
      if (!this.balanceClickable()) return;
      e.stopPropagation();
      e.preventDefault();
      this.toggleBalanceDetail();
    });
    // Плавающая подсказка: this.el Валера 159, Положение и отбортовка определяются renderTip Решение, прогулка в стиле shared Валера TOOLTIP_CSS. 
    this.tip = document.createElement('div');
    this.tip.className = S.TOOLTIP_CLASS;
    this.tip.setAttribute('aria-hidden', 'true');

    stage.appendChild(this.visual);
    stage.appendChild(this.videoA);
    stage.appendChild(this.videoB);
    stage.appendChild(this.hit);
    this.el.appendChild(this.bubble);
    this.el.appendChild(this.tip);
    this.el.appendChild(stage);
    rootEl.appendChild(this.el);
    this.position();
  },

  /** указатель привязки, Трансляция окон и столкновений; Одноразовый AbortController в dispose Единая отмена.  */
  bindEvents() {
    // событие (То же, что и в браузере: pointerdown/move, click, window pointerup/cancel)
    const ac = new AbortController();
    this.ac = ac;
    // Новая панель для каскадного меню., Увеличение ввода в чате может произойти, когда мышь находится на паузе, Не могу дождаться следующего раза mousemove. 
    this.inputRegionResize = new ResizeObserver(() => this.syncInputRegions());
    this.inputRegionElements = new Set();
    this.inputRegionMutation = new MutationObserver(() => this.syncInputRegions());
    this.inputRegionMutation.observe(document.body, { childList: true, subtree: true });
    this.hit.addEventListener('pointerdown', (e) => this.onPointerDown(e), { signal: ac.signal });
    this.hit.addEventListener('pointermove', (e) => this.onPointerMove(e), { signal: ac.signal });
    this.hit.addEventListener('click', (e) => this.onClick(e), { signal: ac.signal });
    this.hit.addEventListener('contextmenu', (e) => this.onContextMenu(e), { signal: ac.signal });
    window.addEventListener('pointerup', (e) => this.onPointerUp(e), { signal: ac.signal });
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e), { signal: ac.signal });
    this.hit.addEventListener('lostpointercapture', (e) => this.onPointerUp(e), { signal: ac.signal });
    // Перетащите изображение на питомца.: Откройте разговор напрямую и установите его в качестве изображения для отправки. (Тот же набор критериев на стороне браузера)
    this.hit.addEventListener('dragover', (e) => this.onDragOverImage(e), { signal: ac.signal });
    this.hit.addEventListener('drop', (e) => this.onDropImage(e), { signal: ac.signal });
    // Нажатие клавиши при наведении: L Начать разговор, Нажмите и удерживайте M говори, D Переключитесь, чтобы сделать, S Скриншот, Z Переключиться в режим сна/просыпайся 3. 
    // Невозможно получать нажатия клавиш, когда окно не в фокусе (Для прозрачных окон showInactive показать, Не отвлекайте внимание)
    window.addEventListener('keydown', (e) => this.onHotkey(e), { signal: ac.signal });
    // Вставить при наведении: Если в буфере обмена есть изображение, просто откройте беседу напрямую (или вступите в уже открытый разговор)
    window.addEventListener('paste', (e) => this.onPasteImage(e), { signal: ac.signal });
    // Нажмите и удерживайте, чтобы говорить 2 keyup Концовка: Это должно быть действительно при нажатии и удержании, и keydown Тот же жизненный цикл
    window.addEventListener('keyup', (e) => this.onHotkeyUp(e), { signal: ac.signal });
    // Добавлять фокус системной клавиатуры один раз, когда ввод текста получает фокус: X11/KWin Не потому, что DOM При фокусировке переведите фокус клавиатуры на окно, 
    // Курсор мигает, если вы его не заполняете., Но кнопка падает на предыдущее окно. Повторное использование критерия shared Валера isTypingTarget, 
    // Всплывающее диалоговое окно и панель дел находятся внутри окна. DOM, Одна комиссия покрывает все. 
    document.addEventListener(
      'focusin',
      (e) => {
        if (S.isTypingTarget(e.target) && window.petBridge && window.petBridge.requestKeyboardFocus) {
          window.petBridge.requestKeyboardFocus();
        }
      },
      { signal: ac.signal },
    );
    // Нажмите, чтобы проникнуть: По умолчанию окно имеет полное проникновение., Переворачивайте и взаимодействуйте, когда курсор входит в зону попадания тела и выходит из нее.; Во время проникновения mousemove По основному процессу
    // перенаправлено в (forward:true), mouseleave Убедитесь, что проникновение возобновляется сразу после того, как курсор покидает окно.. 
    window.addEventListener('mousemove', (e) => this.onMouseMove(e), { signal: ac.signal });
    window.addEventListener(
      'blur',
      () => {
        // Старое меню не должно продолжать занимать прозрачное окно после переключения на другие приложения.; Также отпускайте тягу, когда теряете хват.. 
        this.closeMenu();
        // Не могу получить его, когда отпускаю при обрезке keyup: Здесь не заканчивается, Запись будет идти до тех пор, пока 24 Второй предел
        this.hearHold.release();
        if (this.dragState.active) this.onPointerUp();
        if (!this.chatOpen && !this.todoOpen && !this.noteOpen) this.setInteractive(false);
      },
      { signal: ac.signal },
    );
    const onLeave = () => {
      // Курсор покидает окно: Немедленно закрыть меню, если оно открыто (в окне DOM, Недоступно, если вы уйдете), Восстановить проникновение 2. 
      // Он не будет восстановлен во время перетаскивания, и откроется всплывающее диалоговое окно.: Первый обойдет busy и проиграл pointerup, Для последнего вам нужно оставить курсор и вернуться в поле ввода.. 
      this.closeMenu();
      if (!this.dragState.active) {
        this.hoverBody = false;
        this.setTip(false);
      }
      if (!this.chatOpen && !this.todoOpen && !this.noteOpen && !this.dragState.active) {
        this.setInteractive(false);
      }
    };
    window.addEventListener('mouseleave', onLeave, { signal: ac.signal });
    document.addEventListener('mouseleave', onLeave, { signal: ac.signal });

    // Основной процесс рассказывает историю: Питомец уходит сам по себе, Или страница не может быть получена, когда окно забрано другим окном mousemove, Подсказка всегда будет включена.; 
    // Основной процесс опрашивает курсор в соответствии с курсором, чтобы определить«Только что покинул тело»Позднее уведомление здесь будет закрыто (setTip Идемпотент, и mousemove Определить отсутствие конфликта). 
    if (window.petBridge && typeof window.petBridge.onPointerLeft === 'function') {
      window.petBridge.onPointerLeft(() => ((this.hoverBody = false), this.setTip(false)));
    }

    this.subscribeCollision();
  },

  /**
   * Столкновение между домашними животными (Перекрестное окно broker): Подпишитесь на другие трансляции статуса домашних животных + «был поражен»событие → onDeskHit. 
   * Отписка уничтожается и перерабатывается естественным образом окном (webContents После уничтожения ipc Событие больше не отправляется), Нет необходимости явно отменять. 
   */
  subscribeCollision() {
    this.others = {}; // petId -> {x,y,vx,vy,size,bottomPad} (Последний статус других питомцев, Трансляция из основного процесса)
    this.throwState = null; // Статус в реальном времени в полете (Хит-запрос / Используется для создания отчетов при обнаружении конфликтов с другими окнами.)
    this.pressScoreFired = false; // Баллы сработали в момент нажатия (pointerdown срабатывает; click Соответственно не повторяйте бомбардировки, То же, что и в браузере 2)
    if (window.petBridge && window.petBridge.onFlightStates) {
      window.petBridge.onFlightStates((states) => {
        if (!states || typeof states !== 'object') return;
        const next = {};
        for (const pid of Object.keys(states)) {
          if (pid === this.pet.id) continue; // исключите себя
          const s = states[pid];
          next[pid] = {
            // Столкновение 2 broker Единицей протокола является физический пиксель.: ÷scale Войдите в это окно CSS Отдел
            x: toLocal(Number(s && s.x) || 0),
            y: toLocal(Number(s && s.y) || 0),
            vx: toLocal(Number(s && s.vx) || 0),
            vy: toLocal(Number(s && s.vy) || 0),
            size: toLocal(Number(s && s.size) || 0),
            bottomPad: toLocal(Number(s && s.bottomPad) || 0),
          };
        }
        this.others = next;
      });
      window.petBridge.onPetHit((payload) => {
        const vx = Number(payload && payload.vx);
        const vy = Number(payload && payload.vy);
        if (Number.isFinite(vx) && Number.isFinite(vy)) this.onDeskHit(toLocal(vx), toLocal(vy));
        // Ударенная группа нажимает один и тот же набор переключателей, Порог скорости и оценка состояния воспроизведения для выполнения анимации удара; Летающая группа транслировала это на своей стороне., Не влияйте друг на друга. 
        if (payload && payload.impact === true) {
          this.playImpactAnim(Math.hypot(toLocal(vx), toLocal(vy)));
        }
      });
    }
  },
});
