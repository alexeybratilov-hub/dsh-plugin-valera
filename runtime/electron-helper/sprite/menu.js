/**
 * Меню, вызываемое правой кнопкой мыши: Открыть 3/Закрыть, Отправка действий листа, и рендеринг самостоятельно нарисованных узлов в меню.. 
 *
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * Структура меню и копирование из shared-core (Одинаковая часть на обоих концах); Здесь вы решаете, что делать, только после нажатия на него. 
 * @module dsh-pet/runtime/electron-helper/sprite-menu
 */
'use strict';

// Текст первого пункта меню меняется в зависимости от формы хоста.: Настольное приложение вызывает главное окно, Откройте машину в независимом режиме AI Страница настроек, web Хост открывает сайт. 
const OPEN_LABEL = { desktop: 'Откройте программу', standalone: 'Открыть 3 AI Настройки 2', web: 'Открыть сайт 2' };

/** Длительность пузырька линии отказа от сна (ms): чем по умолчанию 10s Немного короче, Это просто«был обеспокоен»отказ.  */
const SLEEP_REFUSE_BUBBLE_MS = 8000;

Object.assign(PetSprite.prototype, {
  onContextMenu(e) {
    const d = this.dragState;
    if (d.active || d.dragging || this.justDragged || this.menuOpen || this.menuPending) return;
    e.preventDefault();
    // Откройте меню и дождитесь появления каталога поставщика услуг баланса.: Координаты необходимо получить, пока объект события еще действителен., Даже нажатие правой кнопки не открывает вторую.. 
    this.menuPending = true;
    void this.openContextMenu(e.clientX, e.clientY)
      .catch((err) => {
        console.warn('[dsh-pet] Исключение при открытии контекстного меню', err);
      })
      .finally(() => {
        this.menuPending = false;
      });
  },

  /** Открыть контекстное меню: Сначала получите каталог поставщика услуг баланса («Список запросов»Для подменю), Затем смонтируйте в соответствии со структурой по умолчанию..  */
  async openContextMenu(clientX, clientY) {
    this.stopThrow(); // Не запускайте домашних животных до появления меню
    this.stopMove(); // Домашние животные не перемещаются при наведении курсора на меню.
    // Корневой элемент эксклюзивного инструмента для рабочего стола + Дерево меню «Поделиться» (Действие → Классификация 2 → Специальная анимация). Мысли/Диалог отображается безоговорочно: Ручной запуск
    // Не подлежит whisperEnabled Ограничения 2 (Это поле влияет только на автоматический опрос.). Текст и назначение первого элемента меняются в зависимости от формы хоста., См. OPEN_LABEL. 
    // Заказ: Откройте программу / Баланс / Список запросов / Сделать / Мысли / Диалог / С картинками / спать → Дерево действий → Показать местоположение / Обновить конфигурацию / Возврат в исходное положение клавиша. 
    const providers = await S.fetchBalanceProviders(BASE + '/balance/providers');
    if (this.menuOpen) return; // было открыто во время ожидания каталога (Теоретически невозможно попасть, Защита от одной руки)
    const balanceList = providers ? S.balanceProvidersBranch(providers) : null;
    const tools = [
      {
        label: OPEN_LABEL[OPEN_TARGET],
        action: 'open-site',
        hint: OPEN_SHORTCUT_HINT,
      },
      // «Посмотреть баланс»Безусловный показ: Закрыто Также можно нажать на домашних животных balanceEnabled Валера 164, Запросы вручную не ограничиваются переключателями., Я обязательно дам вам ответ после нажатия. 
      { label: S.MENU_LABELS['show-balance'], action: 'show-balance' },
      // «Список запросов»: Каталоги поставщиков услуг на обоих концах имеют одинаковое происхождение.; Весь элемент не отображается, если каталог не может быть получен., Не показывать пустое подменю. 
      ...(balanceList ? [balanceList] : []),
      // «Проверить погоду»Та же категория, что и баланс: Хост принудительно обновляет и записывает sections.env, Пузыри представлены /state драйвер. 
      { label: S.MENU_LABELS['show-environment'], action: 'show-environment' },
      // «Список дел»— единственный вход в панель дел. (При нажатии на питомца панель больше не появляется.), занимает место после баланса. 
      { label: S.MENU_LABELS.todo, action: 'todo', hint: S.TODO_HOTKEY_HINT },
      // «Примечания Размещение»Следите за делами: Это две стороны одного и того же. (Что делать, если / Как это сделать). 
      { label: S.MENU_LABELS.note, action: 'note', hint: S.NOTE_HOTKEY_HINT },
      { label: S.MENU_LABELS.whisper, action: 'whisper' },
      { label: S.MENU_LABELS.chat, action: 'chat', hint: S.CHAT_HOTKEY_HINT },
    ];
    // «С картинками»: Та же ветка, что и на стороне браузера (Включить изображения в диалог / Другие), Нажмите один из них и произнесите предложение.; Когда изображение недоступно
    // Возврат null, Элемент не отображается целиком. Поля начального уровня с самовыравниванием данных (this.pet.memes / chatImageEnabled /
    // chatImageLimit), То же, что и веб-страница flattenConfigPets; Миниатюра перейти BASE Валера /pic/memes Абсолютный адрес
    //  (Окно рабочего стола file://, Относительный путь не может получить изображение.). 
    const memeBranch = S.buildMemeBranch(this.pet, (name) => S.memeThumbUrl(BASE, this.pet.assetRoot, name));
    if (memeBranch) tools.push(memeBranch);
    // спать/Вставай: Во время сна этот предмет«Вставай» (Нажатие на нее эквивалентно пробуждению), Когда бодрствуешь,«спать». Два типа копирайтинга имеют одну и ту же позицию, 
    // в рейтинге«С картинками»После, Дерево действий перед выполнением (То же расположение, что и меню на стороне браузера.). 
    // Эта запись не соответствует animations.sleep Элемент не отображается целиком 2——с комментариями к конфигурации«Не пиши = Нет функции сна»последовательный. 
    if (Array.isArray(this.animations.sleep) && this.animations.sleep.length > 0) {
      if (this.sleeping) tools.push({ label: 'Вставай', action: 'wake', hint: S.SLEEP_HOTKEY_HINT });
      else tools.push({ label: 'спать', action: 'sleep', hint: S.SLEEP_HOTKEY_HINT });
    }
    // После дерева действий указан класс обслуживания: Показать местоположение → Обновить конфигурацию → Возврат в исходное положение клавиша. 
    const tail = [
      // Показать местоположение (Только веб-страница/Только рабочий стол/Оба 2/Ни то, ни другое): Изменить этого питомца display Конфигурация, Вступает в силу после перезагрузки хоста. 
      // Добавить то же подменю, что и на стороне браузера., Копирайтинг и ценности с обеих сторон не будут смещаться. Не открывать и не закрывать окна локально: Окно нажимается при запуске процесса
      // DSH_PET_PETS Создано за один раз, Добавление и удаление на месте не может изменить ни конфигурацию диска, ни количество окон.. 
      S.displayMenuBranch(),
      // Обновить конфигурацию: Попросите хоста перезагрузить рабочий стол Helper, Пересоберите все окна в соответствии с последней конфигурацией.. Действия по техническому обслуживанию, перед возвращением в исходное положение. 
      { label: S.MENU_LABELS.reload, action: 'reload' },
      { label: S.MENU_LABELS.home, action: 'home' },
    ];
    // Пункты стороннего меню объединены в«Еще»Далее 2: label Только прямое разбиение, label Одноименная кнопка owner Меню «Молекула». 
    // в конце——«Еще»Не вставлять между элементом инструмента и действием.. 
    const more = S.buildMoreBranch(this.menuItems);
    // Начальный уровень menu Определите, какие элементы отображаются на первом уровне, В каком порядке; Не достоин (или пустой массив)возвращается как есть, Меню по умолчанию остается неизменным.. 
    const tree = S.applyMenuConfig(
      tools.concat(S.buildMenuTree(this.animations), tail, more ? [more] : []),
      this.pet.menu,
    );
    if (!tree.length) return;
    this.menuOpen = true;
    this.setInteractive(true); // Меню находится внутри окна. DOM: Все окно остается интерактивным при наведении курсора, Восстановить проникновение в зону попадания после закрытия
    this.syncInputBusy();
    window.__dshPetDebug.menuOpen = true;
    const m = S.mountContextMenu({
      tree,
      x: clientX,
      y: clientY,
      // Разрешено только в«Валера 143 ∩ рабочая область»отображается внутри: Поле расширения выходит за пределы экрана, когда питомец приближается к краю, Меню Когда вы войдете туда, вы увидите OS Отрезано
      clamp: this.visibleClampRect(),
      onAction: (leaf) => this.onMenuAction(leaf),
      // Меню было закрыто/Esc Закрыть (Путь к элементу вне меню): Также сбрасывает интерактивные флаги., Восстановить определение зоны попадания
      onClose: () => {
        this.menuOpen = false;
        window.__dshPetDebug.menuOpen = false;
        this.syncInputBusy();
        if (!this.inputBusy()) this.setInteractive(false);
      },
    });
    this.menuClose = m.close;
    this.syncInputRegions(); // mountContextMenu Прямоугольник меню не может быть прочитан, пока макет не будет завершен.
  },

  /** keepFacing = Вызывающая сторона явно указала ориентацию: Пропустить ниже Исправление зеркала для«Текстовые анимации принудительно поворачиваются влево перед воспроизведением по запросу. Исправление»Валера 165, Явные значения имеют приоритет..  */
  onMenuAction(leaf, keepFacing, fromHost) {
    this.closeMenu();
    if (!leaf || typeof leaf !== 'object') return;
    // спать: Действия по прерыванию будут отклонены в момент нажатия.——Воспроизвести строку, Ничего не выполняется. Уступить дорогу, удерживая замок (блокировка=Управление передано третьей стороне). 
    // Всплывающее диалоговое окно, Панель дел, Анимация по требованию — это все поведение на стороне рендеринга., Хост-шлюз не может остановить это; На обоих концах используется одно и то же решение об освобождении. 
    if (this.sleeping && !this.frozen && !fromHost && !S.isSleepAllowedAction(leaf.action)) {
      const pool = Array.isArray(this.pet.sleepRefuseTexts) ? this.pet.sleepRefuseTexts : [];
      const text = pool[Math.floor(Math.random() * pool.length)];
      if (text !== undefined) this.showWhisper(text, undefined, undefined, SLEEP_REFUSE_BUBBLE_MS, false);
      return;
    }
    if (leaf.action === 'third-party') {
      // Сторонние пункты меню: Только 4 (owner, label) Отдайте хостеру, Регистрант сам должен проверить, что именно делать. /menu/events. 
      // Привозите домашних животных id——Один и тот же пункт меню нажимается на разных питомцев, Регистрант должен иметь возможность определить, кто он. 
      if (leaf.owner) {
        S.postAction(BASE + '/menu/click', { owner: leaf.owner, label: leaf.label, pet: this.pet.id }).catch(() => {
          /* Несообщение не влияет на местную: Зарегистрированная сторона, естественно, не получит этот триггер в следующем опросе. */
        });
      }
      return;
    }
    if (leaf.action === 'open-site') {
      // Форма рабочего стола выполняет обратный вызов в главное окно хоста (По соглашению, Имя протокола взято из конфигурации); Оставьте остальные формы в системном браузере по умолчанию, чтобы открыть аутентифицированный адрес.. 
      if (S.chooseOpenAction(OPEN_TARGET) === 'reveal') {
        if (window.petBridge) window.petBridge.focusDshHost(config.revealScheme);
      } else if (window.petBridge) window.petBridge.openDshSite(ORIGIN);
      return;
    }
    if (leaf.action === 'show-balance') {
      this.showBalanceFromMenu(); // Немедленно вытащите весы и покажите их (Не нужно ждать 1s Триггерный опрос, Путь отображения соответствует триггеру цикла)
      return;
    }
    if (leaf.action === 'show-balance-provider') {
      // «Список запросов»Тот, который я заказал: Охватываются только поставщики услуг, использованные для этого обновления., Не писать конфигурацию; Возврат балансового листа, если он не зарегистрирован unsupported. 
      this.showBalanceFromMenu(leaf.provider);
      return;
    }
    if (leaf.action === 'show-environment') {
      this.showEnvironmentFromMenu(); // Принудительное обновление и отображение (Обход кэша хоста, Причину смотрите в комментарии к методу.)
      return;
    }
    if (leaf.action === 'sleep' || leaf.action === 'wake') {
      // Отправлять только запросы, Экран и т. д. sleep Листья не двигаются, пока не вернутся обратно: Названия и время появления трех разделов определяются хостом/Решение конечного автомата на стороне рендеринга (См. setSleep)
      this.postSleepAction(leaf.action);
      return;
    }
    if (leaf.action === 'whisper') {
      // leaf.image Только в«С картинками»Отображается в подпункте меню.: Укажите, какую картинку использовать в этом предложении, Остальные входы не имеют (Все еще рисую картинки случайным образом). 
      this.showWhisperFromMenu(leaf.image); // Немедленно отпусти это host Принудительно сгенерировать и отобразить новое предложение (Обход регулирования; Путь отображения соответствует триггеру цикла)
      return;
    }
    if (leaf.action === 'chat') {
      this.showChatFromMenu(); // Открытие всплывающего диалогового окна. (Сутра памяти host /chat Чтение и запись, Браузер/Общий доступ к одному и тому же экземпляру рабочего стола)
      return;
    }
    if (leaf.action === 'todo') {
      this.toggleTodo(); // Открыть панель дел (Пункт контекстного меню)
      return;
    }
    if (leaf.action === 'note') {
      this.toggleNote(); // Открыть панель заметок (Пункт контекстного меню)
      return;
    }
    if (leaf.action === 'home') {
      this.goHome(); // Отключить роуминг/Переместить 2, Очистить местоположение сеанса, Возврат в раздел конфигурации
      return;
    }
    if (leaf.action === 'set-display') {
      this.setPetDisplay(leaf.display); // Измените положение отображения этого питомца.: напиши display Конфигурация, Вступает в силу после перезагрузки хоста
      return;
    }
    if (leaf.action === 'reload') {
      this.reloadDesktop(); // Попросите хоста перезагрузить рабочий стол Helper: Перестройте все окна домашних животных на рабочем столе в соответствии с последней конфигурацией.
      return;
    }
    if (!leaf.anim) return;
    // Атрибуция получения: Если этот раздел создан сторонним поставщиком услуг по запросу, Номер будет следовать за сменой источника. (Анимационная биография, транслируемая самостоятельно null)
    const playbackId = typeof leaf.playbackId === 'string' && leaf.playbackId ? leaf.playbackId : null;
    // Текстовый класс (noMirror)Зеркально вправо: Принудительно повернуться влево перед вызовом, Избегайте зеркального отображения текста Пропустить, когда. keepFacing Валера 166 (Явные значения имеют приоритет.). 
    if (!keepFacing && S.isNoMirrorAnimation(this.animations.categories, leaf.anim) && this.facing === 'right') {
      this.facing = 'left';
    }
    // Мобильная анимация по запросу: Станьте настоящим мобильным (То же, что и случайное блуждание), Только«Какую анимацию выбрать-»Определяется меню; Если его невозможно переместить, оно перейдет в чистое воспроизведение.. 
    if (this.animations.moves.actions.some((a) => a.name === leaf.anim)) {
      const moved = this.tryMove(leaf.anim, playbackId);
      if (moved === false) this.playOnce(leaf.anim, playbackId);
      // moved === true = Уже перенесено/Идет подбрасывание (Источник не изменен): Этот сегмент на самом деле не будет транслироваться → Ответьте правдиво failed/busy
      else if (moved === true && playbackId) this.reportPlayback(playbackId, 'failed', 'busy');
      return;
    }
    this.playOnce(leaf.anim, playbackId);
  },

  closeMenu() {
    if (this.menuClose) {
      this.menuClose();
      this.menuClose = null;
    }
    this.menuOpen = false;
    window.__dshPetDebug.menuOpen = false;
    this.syncInputBusy(); // Меню выключено: Если нет другого занятия (Перетащите/Всплывающее окно)затем вернитесь к нормальному суждению
    if (!this.inputBusy()) this.setInteractive(false);
  },

  // «Посмотреть баланс»Меню: POST действие позволяет хосту обновить баланс. В итоге делать здесь нечего——Запись листьев изменит номер версии, 
  // Зависший длинный опрос, который сразу же возвращается и отображается (Тот же путь отображения). Данные имеют только один выход (S), Меню отвечает только за его обновление. 
  // Не делай этого balanceEnabled Стробирование: Запросы вручную не ограничиваются переключателями., Даже если на питомца с закрытым балансом щелкнуть один раз, он все равно должен увидеть данные.. 
  // С pet: На этот раз только тот маркер, на который нажали (Хост записывает принадлежность листа); surface=desktop = Это окно представляет собой версию для настольного компьютера.. 
  // provider Если дано, используйте эту компанию для проверки Дети («Список запросов»Валера 167), Охватывает только это обновление; Конфигурация по умолчанию 2 → Следовать за текущим провайдером бесед. 
  showBalanceFromMenu(provider) {
    const pick = provider ? '&provider=' + encodeURIComponent(provider) : '';
    S.postAction(BALANCE_URL + '?pet=' + encodeURIComponent(this.pet.id) + '&surface=desktop' + pick)
      .then((ok) => {
        if (!ok) console.warn('[dsh-pet] Меню просмотра баланса: Не удалось обновить действие' + (provider ? ' provider=' + provider : ''));
      })
      .catch((e) => {
        console.error('[dsh-pet] Исключение при просмотре баланса в меню', e);
      });
  },

  // «Проверить погоду»Меню: То же, что и баланс——POST действие позволяет хосту принудительно обновить и записать sections.env, 
  // Этой стороне не нужно ничего делать., Измененный лист распространяется путем опроса showEnvNow. fresh=1 — единственное значение, которое пользователь может нажать на эту кнопку.: 
  // Обычные разговоры кэшируются (Погода 1 часов), Ручной поиск должен использовать текущий. 
  showEnvironmentFromMenu() {
    S.postAction(ENVIRONMENT_URL + '?pet=' + encodeURIComponent(this.pet.id) + '&surface=desktop&fresh=1')
      .then((ok) => {
        if (!ok) console.warn('[dsh-pet] Запрос погоды в меню: Не удалось обновить действие pet=' + this.pet.id);
      })
      .catch((e) => {
        console.error('[dsh-pet] Погодные аномалии запроса меню', e);
      });
  },

  // «Мысли»Меню: POST действие позволяет хосту немедленно сгенерировать новое предложение (напишите S). Действие не возвращает текст, Текст меняется в зависимости от номера версии на
  // Ожидается длительная доставка опроса. На ручной запуск не влияют whisperEnabled Ограничения 2 (Это поле только закрывает автоматический цикл.). 
  // image Если дано, просто используйте это («С картинками»В меню заказан конкретный пункт): Хост возвращается, когда он не в пуле unknown-image, На этом конце записываются только логи. 
  showWhisperFromMenu(image) {
    // surface Обязательно: Это окно представляет собой версию для настольного компьютера.
    // Окно рабочего стола file://, Голосовой интерфейс должен отключиться bridge Абсолютный адрес; Почему бы не прочитать- say.voiceTo Решение, 
    // Локальный идентификатор был изменен при запуске S.setSurface('desktop') Зарегистрировано. 
    S.setVoiceBase(BASE);
    // Название изображения — это китайский ключ в конфигурации., Требуемая кодировка (Может содержать пробелы и символы полной ширины.)
    const pic = image ? '&image=' + encodeURIComponent(image) : '';
    S.postAction(WHISPER_URL + '?pet=' + encodeURIComponent(this.pet.id) + '&surface=desktop' + pic)
      .then((ok) => {
        if (!ok)
          console.warn('[dsh-pet] Мысли о меню: Не удалось создать действие pet=' + this.pet.id + (image ? ' image=' + image : ''));
      })
      .catch((e) => {
        console.warn('[dsh-pet] Меню ненормально не работает.', e);
      });
  },

  // «Диалог»Меню: Простейшее поле ввода (shared Компонент)——Всплывающее окно исчезает после нажатия Enter для отправки., Ответ отображается в том же стиле, что и Суй Суй Нянь. (Анимация речи +
  // Пузыри 10s), Еще один шаг пользовательского ввода. Память через хост /chat Чтение и запись, Совместное использование браузера и рабочего стола одного и того же экземпляра. 
  // Всплывающее окно следует за областью удара по телу. this.hit (Домашний питомец в середине видео, Верхний правый угол окна видео. ≠ Питомец в правом верхнем углу), Автоматически выводить кадр за пределы области просмотра.; 
  // Всплывающее окно находится внутри окна. Все окно остается интерактивным во время DOM, Валера 158, Восстановить проникновение в зону попадания после закрытия. 
  /** Вставить изображение при наведении: Откройте всплывающее окно с изображением до его открытия., Оставьте его открытым и вставьте; Оставьте простой текст самой системе для обработки.  */
  onPasteImage(e) {
    if (!this.hoverBody) return;
    // Вставить обычным способом, когда фокус находится в поле ввода., Если вы его схватите, текст потеряется.——В этом случае всплывающее окно ответит само собой.
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    const file = S.firstImageFromClipboard(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    if (this.chatMount) {
      void this.chatMount.setImageFile(file);
      return;
    }
    this.showChatFromMenu(file);
  },

  /** Вырезать кадр (Основной процесс занимает экран, на котором находится питомец.); Форма и сторона браузера EncodedImage последовательный, Если вы не можете его получить, оставьте это на усмотрение звонящего..  */
  async captureEncoded() {
    if (!window.petBridge || typeof window.petBridge.captureScreen !== 'function') {
      throw new Error('Текущая среда не поддерживает снимки экрана');
    }
    const shot = await window.petBridge.captureScreen();
    if (!shot) throw new Error('Скрин не захвачен');
    return {
      base64: shot.data,
      mediaType: shot.mediaType,
      bytes: shot.bytes,
      width: shot.width,
      height: shot.height,
      resized: true,
      previewUrl: 'data:' + shot.mediaType + ';base64,' + shot.data,
    };
  },

  /** Клавиша быстрого доступа к скриншоту: Когда всплывающее окно открыто, вставьте изображение в текущее всплывающее окно., Если вы еще не открыли его, откройте его с картинкой.; Даже если вы не можете его перехватить, откройте всплывающее окно и запишите причину..  */
  async screenshotFromShortcut() {
    let encoded;
    try {
      encoded = await this.captureEncoded();
    } catch (error) {
      const reason = 'Не удалось сделать снимок экрана: ' + (error && error.message ? error.message : error);
      if (this.chatMount) {
        this.chatMount.flash(reason);
        return;
      }
      this.showChatFromMenu();
      if (this.chatMount) this.chatMount.flash(reason);
      return;
    }
    if (this.chatMount) {
      this.chatMount.setEncoded(encoded);
      return;
    }
    this.showChatFromMenu(undefined, encoded);
  },

  showChatFromMenu(image, encoded) {
    if (this.chatMount) {
      this.chatMount.close();
      this.chatMount = null;
      return; // включен: Сначала закройте старую
    }
    // Голосовой интерфейс также работает bridge Адрес; Почему бы не прочитать- say.voiceTo Решение (Локальная идентификация запущена setSurface('desktop'))
    S.setVoiceBase(BASE);
    const m = S.mountChatDialog({
      petId: this.pet.id,
      baseUrl: BASE + '/chat',
      surface: 'desktop',
      getAnchor: () => {
        const hit = this.hit.getBoundingClientRect();
        return { x: Math.max(4, hit.right + 6), y: Math.max(4, hit.top + 6) };
      },
      // При перетаскивании на питомца откроется всплывающее окно непосредственно с картинкой.
      ...(image ? { initialImage: image } : {}),
      // Клавиша быстрого доступа к скриншоту: Захваченный кадр base64, Нет 4 File
      ...(encoded ? { initialEncoded: encoded } : {}),
      // Скриншот 2: Основной процесс берет кадр экрана, на котором находится питомец. (JPEG base64), Форма соответствует форме браузера
      capture: () => this.captureEncoded(),
      // Всплывающее окно аналогично меню: Разрешено только в«Валера 143 ∩ рабочая область»отображается внутри, Не будет обрезаться по экрану при переплетении
      clamp: () => this.visibleClampRect(),
      onPlace: () => this.syncInputRegions(),
      onSent: () => {
        // Отправлено успешно: Ответ написан S → Номер версии изменен → Длинный зависший опрос немедленно возвращается и лопается пузырь
        console.info('[dsh-pet] Разговор отправлен pet=' + this.pet.id);
      },
      onClose: () => {
        this.chatMount = null;
        this.chatOpen = false;
        window.__dshPetDebug.chatOpen = false;
        this.syncInputBusy(); // Всплывающее окно закрыто: Вернуться к нормальному суждению 2 (Оставаться занятым, если меню все еще открыто)
        if (!this.menuOpen) this.setInteractive(false); // Восстановить проникновение в зону попадания при отсутствии меню
      },
    });
    this.chatMount = m;
    this.chatOpen = true; // Пробить охрану: Все окно остается интерактивным во время всплывающего окна. Оба конца
    window.__dshPetDebug.chatOpen = true;
    this.syncInputBusy();
    this.setInteractive(true);
  },

  // Сочетания клавиш«Нажмите и удерживайте M говори»Валера 168: Если при нажатии не появляется всплывающее окно, сначала откройте одно, Пусть запишет еще раз; Отпустите только для завершения, Не закрывайте окно, 
  // Результат распознавания попадает в поле ввода и ожидает подтверждения пользователя (Не отправлять автоматически). 
  startHearChat() {
    if (!this.chatMount) this.showChatFromMenu();
    if (this.chatMount) this.chatMount.startHear();
  },

  stopHearChat() {
    if (this.chatMount) this.chatMount.stopHear();
  },

  // Переключатель панели дел: Панель занимает пузырьковый слот (Высший приоритет 2), Валера 158, Возвращение проникновения в зону попадания после закрытия. 
  // Доступно половине браузера shared/todo/panel, Отличается только базовый адрес интерфейса (Рабочий стол Страница file:// Валера 154, должен быть абсолютным адресом). 
  toggleTodo() {
    if (this.todoPanel) {
      this.closeTodo();
      return;
    }
    const panel = S.createTodoPanel({
      baseUrl: BASE + '/todos',
      onClose: () => this.closeTodo(),
      // Нажмите на тело питомца, и оно не закроется.: Перетащить его — обычное требование, В сложенном виде вы не можете двигаться, просматривая список.. 
      keepOpenOn: (target) => typeof target?.closest === 'function' && target.closest('.pet-hit') !== null,
      // внутри строки«📝 N»: Переключиться на панель заметок, и перейдите к первой статье под этим названием задачи.. 
      onOpenNotesForTodo: (todoId) => this.openNotesForTodo(todoId),
      // Голова 2«Открыть заметку»: Переключение на экран списка панели заметок. (Без позиционирования, Удалить все заметки). 
      onOpenNotes: () => this.openNotePanel(null),
    });
    // replaceChildren вместо appendChild: Последняя отрисованная строка все еще остается в пузыре. (Мысли/Баланс), 
    // И renderBubble Возврат раньше, когда панель открыта, Не могу дойти до опорожнения, Если что-то не понятно, оно будет наложено на верхнюю часть панели.. 
    this.bubble.replaceChildren(panel.el);
    this.todoPanel = panel;
    this.todoOpen = true;
    window.__dshPetDebug.todoOpen = true;
    this.renderBubble();
    this.syncInputBusy();
    this.setInteractive(true);
  },

  // Свернуть панель дел: Удалить узел панели, Удалить класс всплывающих вариантов, Затем верните слот к нормальному суждению.. 
  closeTodo() {
    const panel = this.todoPanel;
    if (!panel) return;
    panel.dispose();
    this.todoPanel = null;
    this.todoOpen = false;
    window.__dshPetDebug.todoOpen = false;
    this.renderBubble();
    if (!this.menuOpen && !this.chatOpen && !this.noteOpen) this.setInteractive(false);
  },

  // Переключатель панели примечаний: То же, что и задача (Займите место для пузырьков, Все окно интерактивно, Возвратное проникновение после закрытия). 
  // Доступно половине браузера shared/note/panel; Рабочий стол Страница file:// Валера 154, Интерфейс должен выдавать абсолютный адрес. 
  toggleNote() {
    if (this.notePanel) {
      this.closeNote();
      return;
    }
    this.openNotePanel(null);
  },

  // Из дел«📝 N»Заходите: Только дела id, Конкретная статья будет выбрана самой панелью заметок.. 
  openNotesForTodo(todoId) {
    this.openNotePanel(todoId);
  },

  // Переход от заметки обратно к связанной с ней задаче: Заметки Гуаня, Открыть список дел. 
  openTodoFromNote() {
    this.closeNote();
    if (!this.todoPanel) this.toggleTodo();
  },

  // Создайте панель заметок и поместите ее в пузырьковый слот.. todoId Если не пусто, это означает переход непосредственно к первой статье в этом списке дел.. 
  openNotePanel(todoId) {
    // Две панели являются взаимоисключающими.: Если список дел открыт, сначала закройте его., В противном случае узлы двух панелей будут перекрываться в одном пузыре.. 
    if (this.todoPanel) this.closeTodo();
    const panel = S.createNotePanel({
      baseUrl: BASE + '/notes',
      // Список дел предназначен только для отображения.«Ассоциация«Отправлять еженедельный отчет»»и контекстное меню, Если вы не можете его получить, это не повлияет на сам блокнот.. 
      todosUrl: BASE + '/todos',
      onClose: () => this.closeNote(),
      keepOpenOn: (target) => typeof target?.closest === 'function' && target.closest('.pet-hit') !== null,
      onOpenTodo: () => this.openTodoFromNote(),
      // Масштабирование панели определяется конфигурацией (Третий уровень в карточке внешнего вида и шрифтов), Это же значение используется для расчета верхнего поля окна.. 
      scale: this.pet.notePanelScale,
    });
    this.bubble.replaceChildren(panel.el);
    this.notePanel = panel;
    this.noteOpen = true;
    window.__dshPetDebug.noteOpen = true;
    // Прежде чем переворачивать страницу, сначала необходимо установить панель.: Список извлекается асинхронно, showNotesForTodo Я попробую еще раз после того, как вытащу его. 
    if (todoId) panel.showNotesForTodo(todoId);
    this.renderBubble();
    this.syncInputBusy();
    this.setInteractive(true);
  },

  // Свернуть панель заметок: и closeTodo Тот же стиль, Возвращает проникновение только в том случае, если нет других плавающих слоев.. 
  closeNote() {
    const panel = this.notePanel;
    if (!panel) return;
    panel.dispose();
    this.notePanel = null;
    this.noteOpen = false;
    window.__dshPetDebug.noteOpen = false;
    this.renderBubble();
    if (!this.menuOpen && !this.chatOpen && !this.todoOpen) this.setInteractive(false);
  },

  // «Возврат в исходное положение клавиша»Меню: Отключить роуминг 2/Переместить 2, Очистить местоположение сеанса 2, Возврат в раздел конфигурации 2
  goHome() {
    this.stopThrow();
    this.stopMove();
    this.customPos = null;
    this.position();
  },

  // «Обновить конфигурацию»Меню: Попросите хоста перезагрузить рабочий стол Helper, и страница настроек«Сохранить»Тот же путь перезапуска (Хост 4 POST /reload →
  // syncDesktop). Не перетягивайте на место на стороне рендеринга: Количество окон/display/size Нажато хостом DSH_PET_PETS сборка, и глобальный опрос
  // Одноразовая активация (loopsStarted), При восстановлении на месте не начинается новый цикл или остаются старые таймеры.. 
  // Этот запрос выдается процессом, который собирается перезапуститься, Ответ может никогда не прийти (Срок действия адреса обратного вызова истек, когда хост завершает процесс.), Поэтому нет await, 
  // Не повторять попытку, Ошибка входа только при входе——Сама перезагрузка означает замену процесса. 
  reloadDesktop() {
    fetch(BASE + '/reload', { method: 'POST' }).catch((e) => {
      console.warn('[dsh-pet] Не удалось выполнить запрос на перезагрузку конфигурации. (Хост недоступен?)', e);
    });
  },

  // «Показать местоположение»Меню: Изменить этого питомца 2 display, записывает свою собственную конфигурацию, затем будет перезагружен хостом для вступления в силу.. Значение берется непосредственно из пункта меню, 
  // На стороне рендеринга деривация не выполняется. (Текущий статус подлежит настройке). Не открывать и не закрывать окна локально: Окно нажимается при запуске процесса DSH_PET_PETS Создано за один раз. 
  // и reloadDesktop Та же ситуация: Выбрать 3«Только веб-страница/Ни то, ни другое»Этот процесс будет заменен во время перезагрузки, Поэтому нет await, Не повторять попытку. 
  setPetDisplay(display) {
    if (!display) return;
    fetch(BASE + '/pet-display', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: this.pet.id, display }),
    }).catch((e) => {
      console.warn('[dsh-pet] Не удалось выполнить запрос на показ местоположения (Хост недоступен?)', e);
    });
  },

  /**
   * Пользовательское дерево узлов → DOM (custom Средство рендеринга формы). 
   *
   * tag с белым списком стилей в Слой анализа shared был обрезан., Здесь выполняется только сопоставление: Нет необходимости innerHTML, Отправь сообщение createTextNode, 
   * Таким образом, сторонний контент не внедряется в. Ключ стиля camelCase, Назначено непосредственно el.style Вот и все. 
   */
  renderTree(node) {
    const el = document.createElement(node.tag);
    if (node.style) {
      for (const [key, value] of Object.entries(node.style)) el.style[key] = value;
    }
    if (node.tag === 'img') {
      el.src = node.src || '';
      el.alt = '';
      return el;
    }
    // Текстовые и дочерние узлы могут существовать одновременно: Первое сообщение, Более поздний дочерний узел (и textContent + appendChild находятся в том же порядке)
    if (node.text) el.appendChild(document.createTextNode(node.text));
    for (const child of node.children || []) el.appendChild(this.renderTree(child));
    return el;
  },
});
