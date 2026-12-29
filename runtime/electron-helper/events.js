/**
 * Рабочий стол Helper связь с событием: Баланс, Мысли, Стороннее отображение рабочего статуса и опрос по требованию. 
 *
 * Показать и tick Обратный вызов завис на Загрузить после PetSprite.prototype вкл., должен быть в sprite.js Валера 112 (Перепишите прототип на верхнем уровне.); startLoops все опрошены
 * Единственный вход, boot Вызывается после успеха. не несет ответственности за воспроизведение анимации и рендеринг пузырьков. (См. sprite.js). зависимость constants.js / sprite.js. 
 *
 * @module dsh-pet/runtime/electron-helper/events
 */
'use strict';

// Связь с рабочим статусом: Контейнер опрашивает каждую секунду /state, counter Изменения увеличиваются tick, Кнопка каждого питомца workStatusEnabled Стробирование. 
// Пузырьковая резиденция: thinking/working/result/waiting Переключение из постоянного состояния в другое состояние, success/error 10s Автоматически закрывать, state=null Закрыть 3. 
// анимация: Выполнение циклического воспроизведения среднего диапазона., Воспроизведение конечного состояния снова и снова idle цепочка; В режиме ожидания измените раздел цикла на«Остановиться после воспроизведения». 
PetSprite.prototype.onWorkTick = function onWorkTick(snapshot, tick) {
  if (!this.pet.workStatusEnabled) return; // Привязка рабочего статуса не включена -> Этот питомец полностью невосприимчив к (Совместимо с браузером)
  if (tick === 0 || tick === this.prevWorkTick) return;
  this.prevWorkTick = tick;
  // Занять замок: Не реагирует на рабочий статус при действующей блокировке——Это автоматический источник (Управляется событием задачи), Нет 4«Пользователь вручную хочет»Эта дорога. 
  // Это предложение tick После употребления: Изменения за период проживания прошли, Разморозил applyFreeze Изменить текущее состояние. 
  // Хост-сторона не блокирует этот глобальный сегмент: sections.workStatus используется всеми домашними животными., Пропуск написания также приведет к отключению звука у других питомцев.. 
  if (this.frozen) return;
  const state = snapshot && snapshot.state ? snapshot.state : null;
  this.workState = state; // Текущий рабочий статус: Взаимодействие/Используется для восстановления цикла переключения передач после воспроизведения анимации события.
  // Сеанс, которому принадлежит текущий отображаемый элемент: Нажмите на пузырь, чтобы перепрыгнуть и использовать его.. Внешний слот (`api`)Хост записан null, Здесь распознаются только непустые строки. 
  this.workSessionId =
    snapshot && typeof snapshot.sessionId === 'string' && snapshot.sessionId ? snapshot.sessionId : null;
  const stateChanged = this.prevWorkState !== state;
  this.prevWorkState = state;
  if (!state) {
    // Возврат в режим ожидания: Измените текущую анимацию, которая зацикливается, на«Остановиться после воспроизведения». Выполнить движение на средней дистанции. switchTo(name, false)
    //  (loop=true), Обычно не срабатывает ended; Здесь нет анимации, Цепочка не может получить сигнал продвижения, 
    // Домашние животные застревают на этой рабочей анимации.. Изменить только текущий абзац: Идите после того, как оно закончится handleEnded → playIdle. 
    // Во время сна передняя часть представляет собой цикл положения для сна.: Измени это loop/onended прервет положение сна и вернет случайную цепочку назад., Пропустить. 
    if (!this.sleeping && S.poolIncludes(this.animations.events?.workStatus ?? [], this.anim)) {
      const frontEl = this.front === 0 ? this.videoA : this.videoB;
      if (frontEl) {
        frontEl.loop = false;
        frontEl.onended = () => this.handleEnded();
      }
    }
    // бездействие: Свернуть резидентные пузырьки
    if (this.workTimer !== null) window.clearTimeout(this.workTimer);
    this.workTimer = null;
    this.workOn = false;
    this.workText = null;
    this.workSessionId = null;
    this.renderBubble();
    return;
  }
  const pool = this.animations.events?.workStatus;
  if (!pool || pool.length === 0) {
    console.error('[dsh-pet] Конфигурация отсутствует animations.events.workStatus, Невозможно воспроизвести анимацию рабочего состояния.');
    return;
  }
  const idx = S.WORK_STATUS_INDEX[state];
  const slot = pool[idx];
  if (slot === undefined) {
    console.error('[dsh-pet] work-status Индекс передач за пределами: state=' + state + ' idx=' + idx);
    return;
  }
  const name = S.pickSlot(slot, this.anim); // Произвольное извлечение из слотов массива 1, Избегайте воспроизведения анимации в данный момент (Совместимо с браузером)
  console.log(
    '[dsh-pet] ' +
      new Date().toTimeString().slice(0, 8) +
      ' workStatus pet=' +
      this.pet.id +
      ' state=' +
      state +
      ' -> [' +
      idx +
      '] ' +
      name,
  );
  this.stopMove();
  // Текст в виде всплывающей подсказки 2: Детали задачи имеют приоритет, В противном случае с начального уровня workStatusTexts[шестерня] Случайным образом выбрать предложение; Если файл отсутствует целиком, будет воспроизводиться только анимация.. 
  const textGroup = Array.isArray(this.pet.workStatusTexts) ? this.pet.workStatusTexts[idx] : undefined;
  const configuredText =
    Array.isArray(textGroup) && textGroup.length > 0
      ? textGroup[Math.floor(Math.random() * textGroup.length)]
      : undefined;
  this.workText = (snapshot && snapshot.task) || configuredText || null;
  const terminal = state === 'success' || state === 'error';
  // Пузыри загораются/Свернуть действует только при изменении статуса: Отправьте сообщение с таким же статусом tick Не зажигайте повторно пузыри конечного состояния, которые были автоматически закрыты., В противном случае он будет неоднократно возвращен. 
  if (stateChanged) {
    this.workOn = true;
    if (this.workTimer !== null) window.clearTimeout(this.workTimer);
    this.workTimer = terminal
      ? window.setTimeout(() => {
          this.workOn = false;
          this.renderBubble();
        }, BUBBLE_DURATION_MS)
      : null; // Нефинальное состояние: Резидент 2, Без автоматического свертывания
  }
  this.renderBubble();
  // спать: Пузыри и workState обновлено, Анимация не меняется——Автоматические источники не должны прерывать позы сна. (Цикл позы сна возвращается в машину состояний сна.). 
  if (this.sleeping) return;
  // Семантика цикла: Воспроизведение конечного состояния снова и снова idle; Воспроизвести несколько позиций-кандидатов в нефинальном состоянии один раз. → ended Переход к следующему кандидату; 
  // Бесконечный цикл с одним кандидатом в неконечном состоянии. 
  const rotating = !terminal && Array.isArray(slot) && slot.length > 1;
  if (terminal || rotating) this.playOnce(name);
  else this.switchTo(name, false); // Циклическое воспроизведение (Одиночная анимация/Должность одного кандидата)
};

// Нажмите на значок работы.: отправить«Переход к этому разговору»намерение, Затем попросите основной процесс DSH Главное окно упоминается на переднем плане. 
// Поднимите окно и щелкните правой кнопкой мыши.«Откройте программу»Та же дорога (Протокол саморегистрации приложения, Имя протокола взято из конфигурации): Домашние животные на рабочем столе — это независимые процессы рендеринга., 
// Невозможно вызвать заблокированное окно, Этот переход между процессами может осуществляться только через основной процесс. 
// Намерение сеанса может записывать только листья (Посмотреть договор openapi Валера /focus-session): Процесс рендеринга не может получить службу сеанса страницы.. 
PetSprite.prototype.openWorkSession = function openWorkSession() {
  const sessionId = this.workSessionId;
  if (!sessionId) return;
  S.postAction(FOCUS_SESSION_URL, { sessionId }).then((ok) => {
    if (!ok) console.warn('[dsh-pet] Сеанс перехода: Хост не принял pet=' + this.pet.id);
  });
  if (window.petBridge) window.petBridge.focusDshHost(config.revealScheme);
};

// Событие баланса: Кнопка автоматического опроса balanceEnabled Стробирование, Безусловный ручной запрос. 
// manual = Это обновление запрошено пользователем. (Щелкните правой кнопкой мыши«Посмотреть баланс»/ `/balance` команда): Не ограничено переключателем, Всегда отвечать 2. 
PetSprite.prototype.onBalanceTick = function onBalanceTick(state, tick, manual) {
  if (!this.pet.balanceEnabled && !manual) return; // Автоматический опрос отключается переключателем; Безусловный проход вручную (Совместимо с браузером)
  if (tick === 0 || tick === this.prevTick) return;
  this.prevTick = tick;
  // Занять замок: Не проверять автоматический баланс при действующей блокировке (Это поведение питомца), Запросы вручную, как обычно (Приоритет взаимодействия с пользователем). 
  // Это предложение tick После употребления: В период оккупации этот момент будет считаться прошлым., Никакого повторного посева после оттаивания (Событие происходит мгновенно). 
  if (this.frozen && !manual) return;
  this.showBalanceNow(state, manual);
};

// Баланс недоступен (Поставщик услуг не зарегистрирован / Отсутствуют учетные данные 2 / Не удалось получить данные. 2): Всплывает только всплывающее текстовое описание, Не воспроизводить анимацию шестеренки. 
// Тот же набор явных и неявных сроков и путей успеха; Нет 3 stopMove——На этот раз анимации, позволяющей взять на себя инициативу, нет.. 
// Стробирование: Требования к автоматическому опросу balanceEnabled, Вручную запросить безусловное удаление (включает в себя«Поставщик услуг не поддерживает»Это дело). 
// Сон – это вето: Тот же уровень, что и анимация снаряжения., Ручной запрос не прерывает положение сна.. 
PetSprite.prototype.showBalanceNotice = function showBalanceNotice(state, manual) {
  if (!this.pet.balanceEnabled && !manual) return; // Автоматический опрос отключается переключателем; Безусловный проход вручную
  if (this.frozen && !manual) return; // Занять замок: Не просматривать автоматические источники; Как обычно, вручную (Если пользователь спрашивает, должен быть ответ.)
  if (this.sleeping) return; // Спать, не играя: Положение для сна имеет приоритет над описанием баланса.
  if (!state || state.ok) return;
  this.bubbleOn = true;
  this.balanceWrap = true; // Текстовое описание может состоять из нескольких строк.: renderBubble Примените компактный вариант соответственно (Размер шрифта уменьшен до 0.75, Уменьшенная минимальная ширина)
  this.balanceView = S.balanceBubbleView(state);
  this.balanceState = state; // Держите: Состояние «Недоступно» невозможно расширить., Но чтобы последнее показание баланса не оставалось в поле
  this.balanceViewIndex = 0; // Текстовое описание занимает всего одну страницу. (Номер страницы по balancePageCount Откуда state Рассчитать 3)
  this.renderBubble();
  if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
  this.bubbleTimer = window.setTimeout(() => {
    this.bubbleOn = false;
    this.renderBubble();
  }, BUBBLE_DURATION_MS);
};

// Мысли / Командный пузырь / Ответ на диалог / Очистить и пройти по тому же каналу.: Запишите их все в S Валера pets.<id>.say, 
// автор /state Единый опрос и рассылка соответствующим домашним животным (См. applySayLeaf)——В этом окне содержится только один питомец., Нажмите id Просто нажмите на него. 

// Продвижение плана закрытия речевого всплывающего окна и сброса таймера: Зависание во время синтеза речи, Оставлять короткий хвост после трансляции. 
// Планы и константы в shared/bubble-hold, Поделитесь той же копией с браузером (Поведение обоих концов не может изменяться независимо.). 
PetSprite.prototype.applyWhisperHold = function applyWhisperHold(event) {
  const next = S.reduceBubbleHold(this.whisperHold, event);
  if (next === this.whisperHold) return; // Та же цитата = Ничего не произошло, Не сбрасывать таймер
  this.whisperHold = next;
  this.whisperOn = next.on;
  if (this.whisperTimer !== null) window.clearTimeout(this.whisperTimer);
  this.whisperTimer = null;
  if (next.delayMs !== null) {
    this.whisperTimer = window.setTimeout(() => {
      this.whisperTimer = null;
      this.applyWhisperHold({ kind: 'hide' });
    }, next.delayMs);
  }
  this.renderBubble();
};

// Закройте всплывающую подсказку Точка приземления (POST /bubble/clear Валера 113). Перемещать только пузыри: Анимация воспроизводится сейчас, Пузырь баланса, 
// Не трогайте кружочки рабочего статуса.——Пузыри и действия — это два замка, Выпустить отдельно. и сторона браузера clearWhisperBubble Та же семантика. 
PetSprite.prototype.clearWhisper = function clearWhisper() {
  if (this.bubbleChunkTimer !== null) { window.clearTimeout(this.bubbleChunkTimer); this.bubbleChunkTimer = null; }
  this.bubbleChunkToken = (this.bubbleChunkToken || 0) + 1;
  this.whisperText = '';
  this.whisperView = null;
  this.whisperImage = '';
  this.whisperUrl = '';
  this.applyWhisperHold({ kind: 'clear' });
};

// Лопните речевой пузырь (Точка, в которой пользователь нажимает): Сначала воспроизведите анимацию исчезновения, Выйти после игры clearWhisper. 
// и clearWhisper Та же семантика——Собирайте только пузыри, Не трогайте анимацию и два других вида пузырьков.. 
PetSprite.prototype.popWhisper = function popWhisper() {
  if (!this.whisperClickable()) return;
  this.bubble.classList.add('is-popping');
  window.setTimeout(() => {
    this.bubble.classList.remove('is-popping');
    this.clearWhisper();
  }, WHISPER_POP_MS);
};

// Отображение сломанных мыслей (Этот питомец): Случайно нарисовано events.whisper анимация + Всплывающий текстовый пузырь (Тот же набор семантики синхронизации, что и для баланса). 
// image Да 3 host Случайно выбранное название изображения; url — полный адрес, предоставленный третьей стороной.: Выберите один из двух (host Гарантия уровня принятия решений), 
// Отличается по имени поля, Без обнюхивания. anim === false Пропустить всю ссылку на анимацию. (Нет проверки пула, Не менять источник, Нет 3 stopMove), 
// Итак, отсутствие events.whisper Просто лопнуть пузыри тоже работает. duration === 0 означает, что этот элемент не отображается, без перемещения текущего пузырька
//  (Чтобы свернуть, используйте POST /bubble/clear, Две вещи не пересекаются). 
PetSprite.prototype.showReactionVisual = function showReactionVisual(visual) {
  if (!this.visual || !visual || typeof visual !== 'object' || this.sleeping) return;
  let src = '';
  if (typeof visual.gifId === 'string' && /^gif-u-[a-f0-9]{8,24}$/.test(visual.gifId)) {
    src = BASE + '/meme-gif?id=' + encodeURIComponent(visual.gifId);
  } else if (typeof visual.packId === 'string' && /^[a-z0-9][a-z0-9_-]{1,40}$/.test(visual.packId) && typeof visual.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(visual.id)) {
    src = BASE + '/skin-image?pack=' + encodeURIComponent(visual.packId) + '&skin=' + encodeURIComponent(visual.id);
  } else if (typeof visual.file === 'string' && /^(stickers|gifs)\/[A-Za-z0-9._-]+$/.test(visual.file)) {
    src = BASE + '/capybara/' + visual.file.split('/').map(encodeURIComponent).join('/');
  }
  if (!src) return;
  if (this.visualTimer !== null) { window.clearTimeout(this.visualTimer); this.visualTimer = null; }
  const token = (this.visualToken || 0) + 1;
  this.visualToken = token;
  this.visual.src = src;
  this.visual.alt = typeof visual.description === 'string' ? visual.description : '';
  this.visual.dataset.reaction = typeof visual.id === 'string' ? visual.id : '';
  const ms = Math.max(1200, Math.min(4800, Number(visual.durationMs) > 0 ? Number(visual.durationMs) : 3000));
  this.visualTimer = window.setTimeout(() => {
    this.visualTimer = null;
    if (token !== this.visualToken || !this.visual) return;
    this.visual.src = this.visualBaseUrl;
    this.visual.alt = '';
    delete this.visual.dataset.reaction;
  }, ms);
};

PetSprite.prototype.showWhisper = function showWhisper(text, image, url, duration, anim, visual, bubbleChunks) {
  if (visual && anim !== false) this.showReactionVisual(visual);
  let name = null;
  if (anim !== false) {
    const pool = this.animations.events?.whisper;
    if (!pool || pool.length === 0) {
      console.error('[dsh-pet] Конфигурация отсутствует animations.events.whisper, Невозможно воспроизвести анимацию Суй Суй Ниан.');
      return;
    }
    // Вытягивание случайным образом из всего пула 1 слот (Избегайте воспроизведения анимации в данный момент, Избегайте последовательных повторений); Если слот является кандидатом в массив, он будет рандомизирован внутри файла. (Совместимо с браузером)
    name = S.pickSlot(S.pick(pool, this.anim), this.anim);
  }
  console.log(
    '[dsh-pet] ' +
      new Date().toTimeString().slice(0, 8) +
      ' whisper pet=' +
      this.pet.id +
      (name === null ? '  (Несвязанная анимация)' : ' -> [' + name + ']') +
      ' «' +
      text +
      '»' +
      (image ? ' [' + image + ']' : ''),
  );
  // Сначала запустите анимацию: Оно и продолжительность пузырька — два независимых параметра. (duration=0 Анимация времени все еще транслируется, Только не подпрыгивайте пузырьками)
  // спать: Выстрел в пузырь (Вот как появилась линия отказа), Анимация не меняется——Автоматические источники не должны прерывать позы сна. (Цикл позы сна возвращается в машину состояний сна.). 
  if (name !== null && !this.sleeping) {
    this.stopMove();
    this.playOnce(name);
  }
  if (duration === 0) return;
  // Новые строки должны быть видны: Удалить оставшуюся анимацию исчезновения предыдущего прокола.. 
  this.bubble.classList.remove('is-popping');
  if (this.bubbleChunkTimer !== null) { window.clearTimeout(this.bubbleChunkTimer); this.bubbleChunkTimer = null; }
  const rawChunks = Array.isArray(bubbleChunks) && bubbleChunks.length > 0 && bubbleChunks.every((x) => typeof x === 'string' && x.trim() !== '' && Array.from(x).length <= 100) ? bubbleChunks.map((x) => x.trim()) : String(text ?? '').trim() ? [String(text).trim()] : [];
  const chunkToken = (this.bubbleChunkToken || 0) + 1;
  this.bubbleChunkToken = chunkToken;
  const showChunk = (index) => {
    if (!this.el || !this.el.isConnected || this.bubbleChunkToken !== chunkToken) return;
    const current = rawChunks[index] || '';
    this.whisperView = S.whisperBubbleView({ ok: true, text: current, ts: 0 });
    this.renderBubble();
  };
  this.whisperView = S.whisperBubbleView({ ok: true, text: rawChunks[0] || '', ts: 0 });
  this.whisperText = text;
  this.whisperImage = typeof image === 'string' ? image : '';
  this.whisperUrl = typeof url === 'string' ? url : '';
  const dwellOf = (c) => Math.max(2600, Math.min(6500, 1400 + Array.from(c).length * 52));
  const totalMs = rawChunks.reduce((sum, c) => sum + dwellOf(c), 0) + 500;
  // Оставьте возможность свернуть по плану.: Когда вы захотите прочитать это предложение, Последующее событие начала речи приостанавливает ее. (См. applyWhisperHold). 
  this.applyWhisperHold({ durationMs: Math.max(duration ?? BUBBLE_DURATION_MS, totalMs), kind: 'show' });
  if (rawChunks.length > 1) {
    const step = (index) => {
      if (!this.el || !this.el.isConnected || this.bubbleChunkToken !== chunkToken) return;
      showChunk(index);
      if (index + 1 < rawChunks.length) {
        this.bubbleChunkTimer = window.setTimeout(() => { this.bubbleChunkTimer = null; step(index + 1); }, dwellOf(rawChunks[index]));
      }
    };
    this.bubbleChunkTimer = window.setTimeout(() => { this.bubbleChunkTimer = null; step(1); }, dwellOf(rawChunks[0] || ''));
  }
};

// Отображение баланса (Пузыри + Анимация передач): Периодический опрос и меню по требованию имеют один и тот же путь отображения., Видение и поведение строго совпадают. 
// Лопните пузыри: Вручную запросить безусловное удаление (Даже если он выключен balanceEnabled, Даже без процентной семантики); Для автоматического опроса требуется отображение контента, 
// custom Форма не зависит от процентов.. Анимация снаряжения доступна только тем питомцам, у которых включен баланс., и должно быть основано на процентах, Не работает меню кликов при выключении переключателя.. 
PetSprite.prototype.showBalanceNow = function showBalanceNow(state, manual) {
  if (!state || !state.ok) return;
  const p = S.balancePercent(state);
  if (!manual && p === undefined && state.shape !== 'custom') return; // Автоматический опрос не имеет процентной семантики: Без экипировки, Не играть (Все равно придется отвечать вручную)
  this.bubbleOn = true;
  this.balanceWrap = false; // Обычный размер для пузырьков нормального баланса., Не наследовать компактный вариант последнего текстового описания.
  this.balanceView = S.balanceBubbleView(state);
  this.balanceState = state; // Расширенное окно расчета на основе страниц и строки использования. (balanceView Только две строки свернутого состояния)
  this.balanceViewIndex = 0; // Новый раунд запросов всегда начинается с первой страницы. (Совместимо с браузером)
  this.renderBubble();
  // Пузыри 10s Регулярно пропадает (Отделение от анимации: Даже если нажать на анимацию/Перетащите, чтобы прервать, Пузыри тоже закрываются вовремя; Сначала неоднократно запускать старый таймер)
  if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
  this.bubbleTimer = window.setTimeout(() => {
    this.bubbleOn = false;
    this.renderBubble();
  }, BUBBLE_DURATION_MS);
  // Анимация передач: Питомцы с выключенным переключателем не играют; Нет процентной семантики (Сумма чистого баланса)Также нет оборудования для отображения
  // спать: Пузырь уже горит, Анимация не меняется——Автоматические источники не должны прерывать позы сна. (Цикл позы сна возвращается в машину состояний сна.). 
  if (this.sleeping) return;
  if (!this.pet.balanceEnabled) return;
  if (p === undefined) return;
  const pool = this.animations.events?.balance;
  if (!pool || pool.length === 0) {
    console.error('[dsh-pet] Конфигурация отсутствует animations.events.balance, Невозможно воспроизвести анимацию событий баланса.');
    return;
  }
  const idx = S.balanceEventIndex(p);
  const slot = pool[idx];
  if (!slot) {
    console.error('[dsh-pet] balance Индекс передач за пределами: p=' + p + ' idx=' + idx);
    return;
  }
  const name = S.pickSlot(slot, this.anim); // Произвольное извлечение из слотов массива 1, и избегайте воспроизводимой в данный момент анимации (Избегайте последовательных повторений, Совместимо с браузером)
  this.stopMove();
  this.playOnce(name);
};

// Нажмите на пузырь баланса.: Перейти на следующую страницу (Возврат с последней страницы на первую страницу), Номер страницы по balancePageCount Решение. 
// исчезновение → Изменить контент → постепенно появляется (250ms перед перерисовкой, В противном случае содержимое будет заменено полупрозрачным. = Жесткая вырезка); Также сброшен 10s Таймер, 
// В противном случае нет. 8 На нажатие кнопки уходит всего несколько секунд, а остался только один 2 секунд. Зона поражения состоит из renderBubble конец 3 syncInputBusy() Отчет. 
PetSprite.prototype.toggleBalanceDetail = function toggleBalanceDetail() {
  if (!this.balanceClickable()) return;
  this.balanceViewIndex = (this.balanceViewIndex + 1) % this.balancePageCount();
  this.bubble.classList.add('is-fading');
  if (this.balanceFadeTimer !== null) window.clearTimeout(this.balanceFadeTimer);
  this.balanceFadeTimer = window.setTimeout(() => {
    this.balanceFadeTimer = null;
    this.bubble.classList.remove('is-fading');
    this.renderBubble(); // Перерисовать содержимое + Прямоугольник управления повторным отчетом (Развернутое состояние/Ширина подачи страницы изменена, Прямоугольник тоже должен измениться)
  }, BALANCE_FADE_MS);
  if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
  this.bubbleTimer = window.setTimeout(() => {
    this.bubbleOn = false;
    this.renderBubble();
  }, BUBBLE_DURATION_MS);
};

// Пузырь окружающей среды (Проверить погоду): Хозяин закончил писать sections.env Хою applyEnvLeaf Подключайтесь сюда. 
// Спать, не играя (Приоритет положения для сна); Занятый замок не заблокирован——Одноразовый запрос активных баллов пользователя, Тот же калибр, что и у ручного баланса. 
// Таймер использует собственный envTimer: Доступно для баланса bubbleTimer заранее отстранят друг друга. 
PetSprite.prototype.showEnvNow = function showEnvNow(state) {
  if (!state || state.petId !== this.pet.id) return;
  if (this.sleeping) return;
  this.envState = state;
  this.envOn = true;
  this.renderBubble();
  if (this.envTimer !== null) window.clearTimeout(this.envTimer);
  this.envTimer = window.setTimeout(() => {
    this.envTimer = null;
    this.envOn = false;
    this.renderBubble();
  }, BUBBLE_DURATION_MS);
};

// Сборка опроса: Унифицированное извлечение и запуск контейнеров, Тот же набор путей, что и в браузере. 

// Баланс недоступен → Всплывающее текстовое описание (Периодический опрос и руководство /balance Поделитесь этим путем, Определить в shared): 
// explicit (Ручной запуск)Всегда играть; Автоматический опрос только по причине (Включая поставщиков услуг)Воспроизвести один раз при смене, Избегайте многократного написания одного и того же предложения.. 
// petId Если дашь, просто сыграй этому (Тот, по которому щелкнули в контекстном меню), По умолчанию по-прежнему используются все участники.. 
function applyBalanceNotice(state, explicit, petId) {
  const notice = S.decideBalanceNotice(state, balanceNoticeKey, explicit);
  balanceNoticeKey = notice.key;
  if (notice.show) {
    for (const s of sprites) {
      if (petId !== undefined && petId !== s.pet.id) continue;
      s.showBalanceNotice(state, explicit);
    }
  }
  // Незарегистрированный поставщик услуг — это факт конфигурации (Иллюстрировано пузырьком), Больше никакой чистки зубов console; О других причинах по-прежнему сообщается явно., Никогда не подделывайте балансы
  if (state.reason !== 'unsupported') {
    console.error('[dsh-pet] Не удалось выполнить запрос баланса reason=' + state.reason + (state.message ? ' ' + state.message : ''));
  }
}

// Единый опрос (GET /state, Длинный опрос): Тот же источник данных и запись рендеринга, что и в браузере. 
// Каждый лист = { counter, data }: При первом извлечении запоминается только базовый уровень (Не отображать), После counter Рендеринг только после изменения. 
let stateBaseline = null;
/** Это у меня в руке номер версии S Валера 114 (undefined = Шура, без параметров → Получите всю сумму немедленно) */
let stateSince;
/** Поддерживает ли хост длинный опрос-?полоса отклика counter = Поддержка; Без = Старый хост (немедленно вернет всю сумму, Надо отступить) */
let stateLongPoll = true;

/** Балансовый лист → Показать (Анимация шестеренки воспроизведена успешно. + Пузыри; Недоступная кнопка shared Текстовое описание бомбы решения). 
 *  Пояс из листьев petId только этому питомцу (Тот, по которому щелкнули в контекстном меню), Если не указано иное, все открытые балансы будут отображаться как обычно..  */
function applyBalanceLeaf(leaf) {
  const hit = S.readBalance(leaf);
  if (!hit) return;
  balance = hit.state;
  window.__dshPetDebug.lastBalanceOk = hit.state && hit.state.ok === true;
  if (hit.state.ok) {
    balanceTick++;
    // Не вести трансляцию, если вы спите: Анимация шестеренок и пузыри не обновляются., Ручные запросы не являются исключением. (Приоритет положения для сна)
    for (const s of sprites) {
      if (s.sleeping) continue;
      if (hit.petId !== undefined && hit.petId !== s.pet.id) continue;
      s.onBalanceTick(hit.state, balanceTick, hit.manual);
    }
  } else {
    // Недоступно: manual (По запросу пользователя)Всегда играть, Периодическое обновление происходит только один раз при изменении причины.
    applyBalanceNotice(hit.state, hit.manual, hit.petId);
  }
}

/** Окружающая среда уходит → Соответствует домашним животным, взрывающим экологические пузыри.. `petId` написал Е Цзы«Кто играет», Это окно содержит только один, Нажмите id попадание. 
 *  Спать, не играя (Не прерывайте положение сна); Занятый замок не заблокирован——Это точка пользователя Одноразовый запрос, инициированный«Проверить погоду»Валера 115.  */
function weatherAnchorOf(sprite) {
  try {
    const hit = sprite && (sprite.hit || (sprite.el && sprite.el.querySelector && sprite.el.querySelector('.pet-hit')));
    if (!hit || typeof hit.getBoundingClientRect !== 'function') return undefined;
    const r = hit.getBoundingClientRect();
    const sx = window.innerWidth > 0 ? (window.outerWidth || window.innerWidth) / window.innerWidth : 1;
    const sy = window.innerHeight > 0 ? (window.outerHeight || window.innerHeight) / window.innerHeight : 1;
    return {
      x: window.screenX + r.left * sx,
      y: window.screenY + r.top * sy,
      w: r.width * sx,
      h: r.height * sy,
    };
  } catch {
    return undefined;
  }
}
function applyEnvLeaf(leaf) {
  const state = S.readEnv(leaf);
  if (!state) return;
  const raw = leaf && leaf.data && typeof leaf.data === 'object' ? leaf.data : null;
  if (!raw || !window.petBridge || typeof window.petBridge.showWeather !== 'function') return;
  const target = sprites.find((s) => s.pet && s.pet.id === raw.petId) || sprites[0];
  const anchor = target ? weatherAnchorOf(target) : undefined;
  window.petBridge.showWeather({
    petId: raw.petId,
    ...(typeof raw.region === 'string' ? { region: raw.region } : {}),
    ...(typeof raw.city === 'string' ? { city: raw.city } : {}),
    ...(raw.weather !== undefined ? { weather: raw.weather } : {}),
    ...(typeof state.displaySeconds === 'number' ? { displaySeconds: state.displaySeconds } : {}),
    ...(anchor ? { anchor } : {}),
  });
}

/** Говорящие листья → Воспроизвести говорящую анимацию, соответствующую домашним животным. + Пузыри. `kind: 'clear'` = Свернуть пузырьки, Отдых = Лопните пузырь.  */
function applySayLeaf(petId, leaf) {
  const said = S.readSay(leaf);
  if (!said) return;
  for (const s of sprites) {
    if (s.pet.id !== petId) continue;
    if (said.kind === 'clear') {
      s.clearWhisper();
      continue;
    }
    s.showWhisper(said.text, said.image, said.url, said.duration, said.anim, said.visual, said.bubbleChunks);
    // Оба конца имеют свои собственные решения.: Оставляет перекличку desktop Цай Нянь, Просто всплывающие пузыри, не называя никого и не нажимая на веб-страницу.. 
    // должно оставаться нажатым petId В цикле фильтрации: Каждое окно получает все листья (Глобальный счетчик пробуждает все окна), 
    // Если вывести его за пределы цикла, окна, не содержащие этого питомца, будут читаться вместе., N Домашнее животное на рабочем столе N голосов. 
    S.playSayVoice(said);
  }
}

/** Лист рабочего состояния → Анимация переключения передач каждого питомца + Пузыри (Возврат в режим ожидания 2: state=null используется для схлопывания резидентных пузырей.) */
function applyWorkStatusLeaf(leaf) {
  const snap = S.toWorkStatus(leaf.data);
  if (!snap) return;
  workTick++;
  // Не смотрите и не слушайте, когда засыпаете: Рабочий статус автоматических источников полностью пропускается. (Ни анимация, ни пузырьки не обновляются.), Следующее изменение состояния после пробуждения для перестройки
  for (const s of sprites) if (!s.sleeping) { if (snap.visual) s.showReactionVisual(snap.visual); s.onWorkTick(snap, workTick); }
}

/** Анимированные листья по требованию → Воспроизведите эту анимацию для соответствующего питомца.. 
 *  name Повторное использование той же функции обработки в контекстном меню (Зеркальная коррекция, Мобильный класс, идущий в реальном перемещении), url — полный адрес третьей стороны., 
 *  Меняйте источник только один раз. facing необходимо назначить перед сменой источника sprite——switchTo в onReady нажмите на него, чтобы опубликовать scaleX(-1). 
 *  Не дано facing Просто сохраните текущую ориентацию питомца.; Пропустить, если указано«Текстовые анимации принудительно поворачиваются влево перед воспроизведением по запросу. Исправление»Валера 116.  */
function applyAnimLeaf(petId, leaf) {
  const hit = S.readAnim(leaf);
  if (!hit) return;
  for (const s of sprites) {
    if (s.pet.id !== petId) continue;
    const explicitFacing = hit.facing !== undefined;
    if (explicitFacing) s.facing = hit.facing; // Необходимо использовать перед сменой источника: switchTo нажмите на него, чтобы опубликовать scaleX(-1)
    if (hit.url !== undefined) s.playUrlOnce(hit.url, hit.playbackId);
    else if (hit.name !== undefined)
      s.onMenuAction({ label: hit.name, anim: hit.name, playbackId: hit.playbackId }, explicitFacing, true);
  }
}

/** Лист команды положения → Переместите соответствующего питомца; Мультиплексирование sprite.moveToCenter, Только распространение, Не переписывать кинематику.  */
function applyPositionLeaf(petId, leaf) {
  const hit = S.readPosition(leaf);
  if (!hit) return;
  for (const s of sprites) {
    if (s.pet.id === petId) s.moveToCenter(hit.x, hit.y, hit.mode, hit.duration);
  }
}

/** Команда броска уходит → По углу/Лети с силой; преобразование начальной скорости в shared, Вниз по течению — вся существующая физика бросков..  */
function applyThrowLeaf(petId, leaf) {
  const hit = S.readThrow(leaf);
  if (!hit) return;
  for (const s of sprites) {
    if (s.pet.id === petId) s.throwWith(hit.angle, hit.power);
  }
}

/** Занять створку замка → Соответствует замораживанию домашних животных./Оттепель. Это не инструкция, а статус: sprite Нажмите сами expiresAt Запланированный выпуск, 
 *  Потому что срок действия на стороне хоста ленивый, Не могу нажать«Блокировка исчезла».  */
function applyLockLeaf(petId, leaf) {
  const hit = S.readLock(leaf);
  if (!hit) return;
  for (const s of sprites) {
    if (s.pet.id === petId) s.setLock(hit);
  }
}

/** спящие листья → Соответствует засыпанию питомца./просыпайся 2. Это также состояние, а не инструкция: Три имени выбираются хостом, sprite Просто транслируйте и
 *  Продвигайтесь самостоятельно«Старт 3 (один раз 2)→ цикл 2 (Без ограничений 2)→ Вставай (один раз 2)»——Только сторона рендеринга знает, когда воспроизводится видео..  */
function applySleepLeaf(petId, leaf) {
  const data = leaf && leaf.data;
  if (!data || typeof data !== 'object') return;
  let state;
  if (data.sleeping === false) {
    state = { sleeping: false };
  } else if (data.sleeping === true) {
    // sleeping: true отсутствует какое-либо имя = Недопустимая форма: Не хотелось бы спать (Поддерживать статус-кво), Также не воспроизводить несуществующую анимацию
    for (const key of ['start', 'loop', 'end']) {
      if (typeof data[key] !== 'string' || data[key] === '') return;
    }
    state = { sleeping: true, start: data.start, loop: data.loop, end: data.end };
  } else {
    return; // Неизвестное значение (Старый хост / Грязные данные): Пропустить этот бит
  }
  for (const s of sprites) {
    if (s.pet.id === petId) s.setSleep(state);
  }
}

/** Лист снимка стороннего меню → Укажите каждого питомца. (Контекстное меню собрано соответствующим образом.«Еще»). Это текущее состояние, не является событием, 
 *  Записать один раз при регистрации и перезаписи, Все окна используют один и тот же снимок.  */
function applyMenuLeaf(leaf) {
  const items = S.readMenuItems(leaf ? leaf.data : null, 'desktop');
  for (const s of sprites) s.menuItems = items;
}

/** Сделайте снимок /state. Возврат true = Нажмите на длинный опрос (Хост поддерживает длинный опрос, Вы можете немедленно запросить еще раз).  */
async function pollStateOnce() {
  try {
    const s = await S.fetchState(
      STATE_URL,
      stateLongPoll && stateSince !== undefined ? { since: stateSince, timeoutMs: STATE_WAIT_MS } : undefined,
    );
    if (!s) return false;
    // полоса отклика counter = Хост поддерживает длинный опрос; Без = Старый хост (Не знаю since/timeout, немедленно вернет всю сумму), 
    // В настоящее время должен быть возвращен опрос с фиксированным интервалом., В противном случае этот цикл занят ожиданием. 
    stateLongPoll = typeof s.counter === 'number';
    if (stateLongPoll) stateSince = s.counter;
    if (stateBaseline === null) {
      stateBaseline = S.flattenCounters(s); // Шура: Запомните только базовый уровень, Не отображать (Избегайте запуска/Воспроизведение старых пузырьков при перезагрузке)
      // Пункты стороннего меню — это состояния, а не события.: Скоро будет установлена первая версия., Иначе helper После перезагрузки не появится до следующей регистрации.
      applyMenuLeaf(s.sections ? s.sections.menu : null);
      // Сон — это тоже состояние: helper Перезапустить / После перезагрузки конфигурации хост все еще помнит, что он находится в спящем режиме, Это поле необходимо заполнить один раз.; 
      // В противном случае сторона рендеринга будет отображаться как активная., И хост«уже спит»Не писать обратно листья, Возможно восстановление только после перезагрузки хоста. 
      for (const [petId, entry] of Object.entries((s && s.pets) || {})) {
        if (entry && entry.sleep && entry.sleep.data !== null) applySleepLeaf(petId, entry.sleep);
      }
      return true;
    }
    for (const change of S.takeChanged(s, stateBaseline)) {
      if (change.leaf.data === null) continue;
      if (change.path === 'sections.balance') applyBalanceLeaf(change.leaf);
      else if (change.path === 'sections.env') applyEnvLeaf(change.leaf);
      else if (change.path === 'sections.workStatus') applyWorkStatusLeaf(change.leaf);
      else if (change.path === 'sections.menu') applyMenuLeaf(change.leaf);
      else if (change.path.startsWith('pets.') && change.path.endsWith('.say')) {
        // Питомец id Разрешить точки: по префиксу/Суффиксный фрагмент, Никогда 4 split('.')
        applySayLeaf(change.path.slice('pets.'.length, -'.say'.length), change.leaf);
      } else if (change.path.startsWith('pets.') && change.path.endsWith('.anim')) {
        // Анимация по запросу: Также нажмите префикс/Суффиксный фрагмент (counter Приращение при каждой записи, Даже двойной щелчок приведет к распространению дважды.)
        applyAnimLeaf(change.path.slice('pets.'.length, -'.anim'.length), change.leaf);
      } else if (change.path.startsWith('pets.') && change.path.endsWith('.position')) {
        // Команда позиционирования: Также нажмите префикс/Суффиксный фрагмент, Никогда 4 split('.')
        applyPositionLeaf(change.path.slice('pets.'.length, -'.position'.length), change.leaf);
      } else if (change.path.startsWith('pets.') && change.path.endsWith('.throw')) {
        // Команда выброса: То же, что и выше
        applyThrowLeaf(change.path.slice('pets.'.length, -'.throw'.length), change.leaf);
      } else if (change.path.startsWith('pets.') && change.path.endsWith('.lock')) {
        // Занять замок: То же, что и выше, в разрезе, Никогда 4 split('.'). Это состояние, а не инструкция (См. applyLockLeaf)
        applyLockLeaf(change.path.slice('pets.'.length, -'.lock'.length), change.leaf);
      } else if (change.path.startsWith('pets.') && change.path.endsWith('.sleep')) {
        // спать: То же, что и выше, в разрезе. Это состояние, а не инструкция (См. applySleepLeaf)
        applySleepLeaf(change.path.slice('pets.'.length, -'.sleep'.length), change.leaf);
      }
    }
    return true;
  } catch {
    /* Облегченный опрос завершается с ошибкой: Повторите попытку на следующем такте. */
    return false;
  }
}

function startLoops() {
  if (loopsStarted) return;
  loopsStarted = true;

  // Перерисовываем пузырь, как только меняется состояние голоса.: Крутитесь по кругу → Динамик (или возврат без нижнего индекса)должно быть отражено немедленно, 
  // Не могу дождаться следующего сообщения, чтобы перерисовать пузырь.. Недоступно на настольном компьютере. react, Перерисовывать можно только вручную по подписке. 
  S.subscribeVoiceState(() => {
    for (const s of sprites) s.renderBubble();
  });

  // Начало каждого предложения речи/Покончите с планом по разрушению двигательного пузыря.: Пузыри зависают, когда синтез медленный, Собирать после трансляции. 
  // Распознавание предложений по тексту: В этом окне содержится только один питомец., Но то же состояние — это модуль-одиночка, Распознайте предложение, чтобы не обвинять других.. 
  S.subscribeVoiceUtterance((event) => {
    // Конечный автомат распознает только hold/release, Голос предоставлен start/end: Перевод и веб-страница используют одну и ту же копию, Не пишите каждое снова. 
    const hold = S.utteranceToHold(event);
    for (const s of sprites) if (s.whisperText === event.text) s.applyWhisperHold(hold);
  });

  // Единый опрос — это длительный опрос с автоматическим планированием. (Запрос → Обработка → Немедленно запросите еще раз): Хост зависает, если версия не меняется, В режиме ожидания
  // 1 Запрос/секунд, Получите его, как только поменяются листья. В этом окне содержится только один питомец., Таким образом, каждое окно запускает копию; глобальный счетчик означает
  // Любая запись выводит из спящего режима все окна. (намеренно). 
  const stateLoop = async () => {
    const hit = await pollStateOnce();
    setTimeout(() => void stateLoop(), hit && stateLongPoll ? 0 : 1000);
  };
  void stateLoop();
}
