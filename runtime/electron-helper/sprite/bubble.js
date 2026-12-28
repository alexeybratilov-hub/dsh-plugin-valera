/**
 * Отрисовка пузырьков и подсказок при наведении: Рабочий статус / Мысли / Три раздела содержимого баланса имеют общий слот для пузырьков., Выберите один для отображения в соответствии с приоритетом. 
 *
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * Статус экземпляра только для чтения, кроме Не пишите никаких полей кроме DOM и syncInputBusy() Валера 153. 
 * @module dsh-pet/runtime/electron-helper/sprite-bubble
 */
'use strict';

Object.assign(PetSprite.prototype, {
  setTip(on) {
    // Главный выключатель (main.nameTooltipEnabled): false Источник не отображается; Отсутствующие клавиши обрабатываются в соответствии с отображением. 
    // Стробирование размещается здесь, а не в каждой точке вызова.: И то и другое input.js Следуйте ко входу в зону поражения., — это тоже меню./Всплывающее окно, закрывающее вход. 
    const next = !!on && !(config && config.nameTooltipEnabled === false);
    if (next === this.tipOn) return;
    this.tipOn = next;
    this.renderTip();
  },

  /**
   * Отображение плавающих подсказок: текст = Отображаемое имя питомца 2 (Хост гарантированно не равен нулю.); Местоположение 2 = Курсор внизу справа (Невозможно установить автоматическое отбортовывание.), 
   * Критерий позиционирования доступен браузеру shared Валера tooltipPlacement. 
   *
   * Курсор сохраняет координаты области просмотра., и подсказка position:fixed, DOM Относительное окно координат, Итак, вычтите начало координат окна здесь. 
   * Сохранять координаты области просмотра вместо координат окна., потому что окно будет двигаться вместе с питомцем: Здесь выполняется перерасчет только на основе текущего источника., Курсор не будет смещаться при вставке. 
   */
  renderTip() {
    if (this.tip.textContent !== this.pet.name) this.tip.textContent = this.pet.name;
    const cursor = this.tipCursor;
    if (cursor) {
      const winX = this.pos.x - this.winOffset.x;
      const winY = this.pos.y - this.winOffset.y;
      const winW = this.size + this.margin.l + this.margin.r;
      const winH = this.winH + this.margin.t + this.margin.b;
      // Разрешенный диапазон отображения = Валера 143 ∩ Рабочая область экрана, в которой находится курсор: Простое нажатие на клип окна выведет его за пределы экрана., Простое нажатие на папку рабочей области приведет к
      // За окном 2 (html/body Да 3 overflow:hidden, Все еще невидим). 
      const area = S.resolveRect(WORK_AREAS, cursor.x, cursor.y) ?? { x: winX, y: winY, width: winW, height: winH };
      const x0 = Math.max(winX, area.x);
      const y0 = Math.max(winY, area.y);
      const x1 = Math.min(winX + winW, area.x + area.width);
      const y1 = Math.min(winY + winH, area.y + area.height);
      const p = S.tooltipPlacement(
        { x: cursor.x - winX, y: cursor.y - winY },
        { w: this.tip.offsetWidth, h: this.tip.offsetHeight },
        { x: x0 - winX, y: y0 - winY, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) },
        this.size * S.TOOLTIP_GAP_RATIO,
      );
      this.tip.style.left = p.x + 'px';
      this.tip.style.top = p.y + 'px';
    }
    this.tip.classList.toggle('is-on', this.tipOn);
    window.__dshPetDebug.tooltipOn = this.tipOn;
  },
  renderBubble() {
    // Панель дел занимает место в пузырьке и имеет наивысший приоритет.: Это окно, активно открытое пользователем, Все остальные пузыри лопнут.. 
    // Панель вставляется снаружи DOM, Перестроить innerHTML сотрет себя, Так что этот абзац лишь дополняет скрытый и уступающий путь. 
    this.bubble.classList.toggle('dsh-pet-todo-bubble', this.todoOpen);
    if (this.todoOpen) {
      // Расширенная ветка панели return, Здесь необходимо изменить слот: Держите 'whisper' приведет к тому, что трафик по кликам будет считаться проколом.. 
      this.bubbleSlot = 'todo';
      this.bubble.classList.remove(
        'is-whisper',
        'is-clickable',
        'is-expanded',
        S.MEME_BUBBLE_CLASS,
        'dsh-pet-note-bubble',
      );
      this.bubble.classList.add('is-on');
      window.__dshPetDebug.lastBubbleTitle = 'Список дел';
      this.syncInputBusy();
      return;
    }
    // Панель заметок также подключается снаружи. DOM: Только раскрывается и уступает дорогу, Не перестраивать innerHTML (сотрет себя). 
    this.bubble.classList.toggle('dsh-pet-note-bubble', this.noteOpen);
    if (this.noteOpen) {
      // То же, что и todoOpen: Смена слота при занятии слота, В противном случае щелчок будет расценен как удар по нарушению мысли.. 
      this.bubbleSlot = 'note';
      this.bubble.classList.remove(
        'is-whisper',
        'is-clickable',
        'is-expanded',
        S.MEME_BUBBLE_CLASS,
        'dsh-pet-todo-bubble',
      );
      this.bubble.classList.add('is-on');
      window.__dshPetDebug.lastBubbleTitle = 'Примечания Размещение';
      this.syncInputBusy();
      return;
    }
    // Одиночный пузырьковый слот: Одновременно отображается только один (Приоритет 2: Последняя миссия > Мысли/Диалог > Баланс > Нефинальные задачи). 
    // Финальное задание не сдастся: Завершено/Пузырь неудач только выживает 10s, Если вас толкнут вниз, вы вообще не сможете его увидеть.; Непоследний резидент пузыря, Уступите дорогу нулевым потерям. 
    // Пузырь работы имеет тот же стиль, что и разбитые мысли. (Адаптивная ширина + Автоматический перенос строк); Знак иллюстрации передан CSS (Отменить с изображением min-width). 
    // Изображение URL Те же правила, что и для видео: Биография BASE Валера 123 (Рабочий стол Страница file:// Валера 154, должен быть абсолютным адресом), Тот же принцип применим и к материальному корню.. 
    const workOn = !!(this.workOn && this.workText);
    const whisperOn = !!(this.whisperOn && this.whisperView);
    const balanceOn = !!(this.bubbleOn && this.balanceView);
    const envOn = !!(this.envOn && this.envState);
    const workTerminal = this.workState === 'success' || this.workState === 'error';
    const slot =
      workTerminal && workOn
        ? 'work'
        : whisperOn
          ? 'whisper'
          : balanceOn
            ? 'balance'
            : envOn
              ? 'env'
              : workOn
                ? 'work'
                : 'none';
    // Запомнить текущий слот: Обработка кликов в init.js, Должен знать«Какой пузырь сейчас отображается-»Только тогда мы сможем отличить перелистывание страниц от пропуска разговора.. 
    this.bubbleSlot = slot;
    // Выберите одну из двух форм с картинками: url Использовать полный адрес, image Введите путь к пакету смайлов в соответствии с корнем материала.; стиль/class поделился. 
    const whisperImg =
      slot === 'whisper'
        ? this.whisperUrl
          ? S.createMemeImageFromUrl(this.whisperUrl)
          : S.createMemeImage(this.whisperImage, BASE, this.assetRoot)
        : null;
    this.bubble.classList.toggle(
      'is-whisper',
      // Баланс«Текстовое описание»Также устанавливается компактный вариант: Размер шрифта меньше., Уменьшенная минимальная ширина, Многострочные описания стали более компактными.
      slot === 'whisper' || slot === 'work' || (slot === 'balance' && this.balanceWrap),
    );
    this.bubble.classList.toggle(S.MEME_BUBBLE_CLASS, !!whisperImg);
    // Можно нажать/Разверните два класса статуса: Можно нажать → Пузыри участвуют в зоне попадания (См. syncInputRegions); index>0 → Более широкая рамка и компактный размер шрифта.. 
    // Расширенное состояние встроено только windows страница сведений об окне и использовании; custom Каждая страница является одноранговой., При переворачивании страниц компактный размер шрифта не уменьшается.. 
    const isCustom = !!(this.balanceState && S.customViews(this.balanceState));
    const workClickable = this.workClickable();
    // Речевые пузыри также можно щелкнуть: Нажмите, чтобы пробить его (Диверсия в init.js, Действие 3 popWhisper). 
    const clickable = (slot === 'balance' && this.balanceClickable()) || workClickable || this.whisperClickable();
    const expanded = slot === 'balance' && clickable && !isCustom && this.balanceViewIndex > 0;
    this.bubble.classList.toggle('is-clickable', clickable);
    this.bubble.classList.toggle('is-expanded', expanded);
    if (slot === 'none') {
      // Ни на одном из трех нет контента для отображения.: Скрыть (Не занимает места, Он не будет блокировать ни один слой)
      this.bubble.classList.remove('is-on');
      window.__dshPetDebug.lastBubbleTitle = '';
      this.syncInputBusy(); // Пузырь исчез → Отменяет контрольный прямоугольник и busy отметка (В противном случае во всем окне все еще остается кликабельная область.)
      return;
    }
    this.bubble.innerHTML = '';
    // Переключатель ширины пузырька с шестеренкой относится только к этому рендерингу.: Сначала очистите его, Избегайте переключения с баланса на другие slot остается
    this.bubble.classList.remove('is-tier');
    if (slot === 'work') {
      const line = document.createElement('div');
      line.textContent = this.workText;
      this.bubble.appendChild(line);
    } else if (slot === 'whisper') {
      // С картинками (shared создано <img> + Общие стили): Сначала посмотрите на картинку, а затем прочитайте слова
      if (whisperImg) this.bubble.appendChild(whisperImg);
      const line = document.createElement('div');
      line.textContent = this.whisperView[0]?.text ?? '';
      this.bubble.appendChild(line);
      // Значок голосового статуса: idle Ничего не добавляйте, если; failed Использовать беззвучный динамик, означает, что предложение не было зачитано
      const voice = S.getVoiceState();
      if (voice !== 'idle') {
        S.injectMemeBubbleCss(); // Стиль угловых меток такой же, как на прилагаемом рисунке. CSS, Общий доступ на обоих концах
        const badge = document.createElement('span');
        badge.className =
          'dsh-pet-voice-badge' + (voice === 'loading' ? ' is-loading' : '') + (voice === 'failed' ? ' is-failed' : '');
        badge.setAttribute('aria-hidden', 'true');
        if (voice === 'ready') badge.textContent = '🔊';
        else if (voice === 'failed') badge.textContent = '🔇';
        this.bubble.appendChild(badge);
      }
    } else if (this.balanceState && S.customViews(this.balanceState)) {
      // custom Форма 2: Собственное дерево узлов третьей стороны. Индекс страницы извлекает текущую страницу; Переход к последней странице при уменьшении количества страниц., Не отображать оставшиеся страницы. 
      const views = S.customViews(this.balanceState);
      const page = views[Math.min(this.balanceViewIndex, views.length - 1)];
      if (page) this.bubble.appendChild(this.renderTree(page));
    } else if (slot === 'env') {
      // Пузырь окружающей среды: Валера 63 + Температура крупными символами + Китайская фраза + Три строки значений ключей + Сноска наблюдения (Просмотры и копирование из shared)
      this.renderEnvBubbleContent();
    } else {
      // Здесь вычисляются строки развернутого состояния: renderBubble — путь рендеринга только для чтения., Не кэшировать (Баланс меняется каждый раунд., Вместо этого кеш будет аннулирован синхронно)
      // Содержимое каждой страницы имеет то же происхождение, что и номер страницы. (S.balancePageView / S.balancePageCount): Больше не нажимайте«index>0 т.е. сведения об окне»Бинарное дифференцирование, 
      // В противном случае вновь добавленная страница использования будет сосредоточена на той же странице, что и подробные сведения.. Возврат к кэшированной первой строке экрана, когда нет показаний. 
      const rows = this.balanceState ? S.balancePageView(this.balanceState, this.balanceViewIndex) : this.balanceView;
      const hasTier = rows.some((r) => r.role === 'tier');
      if (hasTier) {
        // deepseek Линия баланса: Баланс (пик/Долина)¥x — Раскраска слов в виде шестеренки
        // Строка срыва — это три абзаца, образующие предложение.: Вместо этого используйте выравнивание по левому краю и индивидуально увеличивайте ширину. (См. index.html Валера is-tier)
        this.bubble.classList.add('is-tier');
        const line = document.createElement('div');
        line.className = 'pet-bub-row pet-bub-tier-line';
        for (const r of rows) {
          const span = document.createElement('span');
          if (r.role === 'tier') span.className = 'pet-bub-tier pet-bub-tier-' + r.tier;
          span.textContent = r.text;
          line.appendChild(span);
        }
        this.bubble.appendChild(line);
      } else {
        for (const r of rows) {
          // Развернуть строку = окно: имя окна + Индикатор выполнения + Процент использования + Сбросить обратный отсчет, Четыре абзаца flex Пиры, Съесть оставшуюся ширину. 
          if (r.role === 'quota') {
            const row = document.createElement('div');
            row.className = 'pet-bub-quota';
            const label = document.createElement('span');
            label.className = 'pet-bub-quota-label';
            label.textContent = r.label;
            const bar = document.createElement('span');
            bar.className = 'pet-bub-quota-bar';
            const fill = document.createElement('i');
            fill.className = 'pet-bub-quota-fill pet-bub-quota-' + r.tone;
            fill.style.width = Math.max(0, Math.min(100, r.percent)) + '%';
            bar.appendChild(fill);
            const used = document.createElement('span');
            used.className = 'pet-bub-quota-used';
            used.textContent = r.usedText;
            const reset = document.createElement('span');
            reset.className = 'pet-bub-quota-reset';
            reset.textContent = r.resetText;
            row.append(label, bar, used, reset);
            this.bubble.appendChild(row);
            continue;
          }
          // Страница использования: Три строки и два столбца, Всего – единственное громкое слово; Введите 2/Создайте акцентный цвет, Остальная часть вторичного серого. 
          if (r.role === 'usage') {
            const box = document.createElement('div');
            box.className = 'pet-bub-usage';
            const line = (cells) => {
              const row = document.createElement('div');
              row.className = 'pet-bub-usage-line';
              for (const cell of cells) {
                const span = document.createElement('span');
                span.className = cell.cls;
                span.textContent = cell.text;
                row.appendChild(span);
              }
              return row;
            };
            // Полоса соотношения входа и выхода: Ширина — это реальная пропорция, Обычно мнение подавляющего большинства, Однотонные полосы — это нормально.. 
            const bar = document.createElement('div');
            bar.className = 'pet-bub-usage-bar';
            if (r.inputPercent !== undefined) {
              const inBar = document.createElement('i');
              inBar.className = 'pet-bub-usage-bar-in';
              inBar.style.width = r.inputPercent + '%';
              const outBar = document.createElement('i');
              outBar.className = 'pet-bub-usage-bar-out';
              outBar.style.width = 100 - r.inputPercent + '%';
              bar.append(inBar, outBar);
            }
            box.append(
              line([
                { cls: 'pet-bub-usage-title', text: r.title },
                { cls: 'pet-bub-usage-total', text: r.total },
              ]),
            );
            if (r.inputPercent !== undefined) box.appendChild(bar);
            box.append(
              line([
                { cls: 'pet-bub-usage-in', text: r.input },
                { cls: 'pet-bub-usage-out', text: r.output },
              ]),
              line([
                { cls: 'pet-bub-usage-period', text: r.period },
                { cls: 'pet-bub-usage-spend', text: r.spend },
              ]),
            );
            this.bubble.appendChild(box);
            continue;
          }
          const div = document.createElement('div');
          if (r.role === 'error') div.className = 'pet-bub-err';
          else if (r.role === 'sub') div.className = 'pet-bub-sub';
          div.textContent = r.text;
          this.bubble.appendChild(div);
        }
      }
    }
    this.bubble.classList.add('is-on');
    window.__dshPetDebug.lastBubbleTitle = this.bubble.textContent.slice(0, 60);
    // Содержимое пузырька/Размер изменен → Повторно сообщите об управляющем прямоугольнике и синхронизируйте его. busy отметка. Это точка конвергенции всего скрытого и скрытого контента.. 
    this.syncInputBusy();
  },

  /** Содержимое пузырька окружающей среды: Вид с shared Валера envBubbleView (Та же копия, что и веб-страница), Стройте только здесь DOM.  */
  renderEnvBubbleContent() {
    const view = S.envBubbleView(this.envState);
    const title = document.createElement('div');
    title.className = 'pet-bub-title';
    title.textContent = view.title;
    this.bubble.appendChild(title);
    if (view.emptyText !== undefined) {
      const line = document.createElement('div');
      line.textContent = view.emptyText;
      this.bubble.appendChild(line);
      return;
    }
    const main = document.createElement('div');
    main.className = 'pet-env-main';
    main.appendChild(this.envIconNode(view.icon || []));
    const temp = document.createElement('span');
    temp.className = 'pet-env-temp';
    temp.textContent = view.temperature || '';
    const summary = document.createElement('span');
    summary.className = 'pet-env-summary';
    summary.textContent = view.summary || '';
    main.append(temp, summary);
    this.bubble.appendChild(main);
    for (const row of view.rows) {
      const line = document.createElement('div');
      line.className = 'pet-bub-row';
      const label = document.createElement('span');
      label.className = 'pet-bub-sub';
      label.textContent = row.label;
      const value = document.createElement('span');
      value.className = 'pet-bub-val';
      value.textContent = row.value;
      line.append(label, value);
      this.bubble.appendChild(line);
    }
    if (view.footer !== undefined) {
      const foot = document.createElement('div');
      foot.className = 'pet-env-foot';
      foot.textContent = view.footer;
      this.bubble.appendChild(foot);
    }
  },

  /** Значок погоды Геометрия: Валера 39 shared Валера 155 (path / line / circle)записать в абзац SVG.  */
  envIconNode(shapes) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const shape of shapes) {
      let node;
      if (shape.kind === 'path') {
        node = document.createElementNS(NS, 'path');
        node.setAttribute('d', shape.d);
      } else if (shape.kind === 'line') {
        node = document.createElementNS(NS, 'line');
        node.setAttribute('x1', shape.x1);
        node.setAttribute('y1', shape.y1);
        node.setAttribute('x2', shape.x2);
        node.setAttribute('y2', shape.y2);
      } else {
        node = document.createElementNS(NS, 'circle');
        node.setAttribute('cx', shape.cx);
        node.setAttribute('cy', shape.cy);
        node.setAttribute('r', shape.r);
      }
      svg.appendChild(node);
    }
    const wrap = document.createElement('span');
    wrap.className = 'pet-env-icon';
    wrap.appendChild(svg);
    return wrap;
  },
});
