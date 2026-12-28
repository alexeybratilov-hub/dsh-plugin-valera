/**
 * Конечный автомат воспроизведения: Изменить источник, Чередование переда и спины, Концовка, Замораживание и занятие блокировок, Случайная цепочка бездействия. 
 *
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * Состояние экземпляра, доступного только для чтения, такое же, как shared-core функция выбора пула, Побочные эффекты DOM Источник видео и this.* поле. 
 * @module dsh-pet/runtime/electron-helper/sprite-playback
 */
'use strict';

Object.assign(PetSprite.prototype, {
  switchTo(next, nextOnce, playbackId, url) {
    if (!next) return;
    // «Какой сегмент сейчас воспроизводится-»Просто напишите сюда: ended Отвлечение, Вернуться к патчу простоя, Случайная цепочка, чтобы избежать дублирования и прочитать ее.. 
    // При передаче вызывающему абоненту на обслуживание switchTo(x, false) оставит просроченные значения, events.js Решение 5«Это рабочая анимация-»никогда не будет установлен. 
    this.anim = next;
    this.once = !nextOnce;
    const pending = this.pending;
    if (pending && pending.anim === next && pending.once === nextOnce) {
      // Предотвращение сильных ударов (Цель клика по одиночной анимации=Текущая анимация, Не воспроизводить заново): Все еще потребляет Q Маркер, Нажмите текущее видео на переднем плане., 
      // Гарантия«Щелкните единственную анимацию»Обратная связь при экструзии не теряется при (Изоморфен браузеру). 
      if (this.pendingSquash) {
        this.pendingSquash = false;
        this.startSquash(this.front === 0 ? this.videoA : this.videoB);
      }
      // Цель этой трансляции по запросу изначально транслировалась (Источник не менял, но он все еще воспроизводится)→ Ответьте правдиво playing, В противном случае вызывающему абоненту остается только ждать. timeout
      if (playbackId) {
        this.playback = playbackId;
        this.reportPlayback(playbackId, 'playing');
      }
      return;
    }
    const gen = ++this.gen;
    this.pending = { anim: next, once: nextOnce, gen };
    const target = this.front === 0 ? this.videoB : this.videoA;
    const el = target;
    if (!el) return;
    // Адрес материала двумя способами: url В форме напрямую используется полный адрес, предоставленный третьей стороной. (Хост имеет scheme застрял 2 http/https, 
    // Нет опыта bridge, И не ссорьтесь BASE); name Кнопка формы«Материальный корень + Имя 2»бой. 
    el.src = url || this.assetBase + encodeURIComponent(next) + (S.ANIMATION_EXT || '.webm');
    el.loop = !nextOnce;
    el.muted = true;
    el.autoplay = true;
    el.playsInline = true;
    el.onended = nextOnce ? () => this.handleEnded() : () => this.restartLoop(el);
    // Загрузка итоговой строки (То же, что и в браузере 3 10s тайм-аут): Должен быть освобожден, если загрузка материала не удалась или застряла. pending, Иначе зависнет навсегда——
    // Та же цель будет поглощена анти-ребранчем, Разные цели зависят от gen переопределить 2, Производительность«После нажатия нет ответа». 
    const loadGuard = (why) => {
      if (!this.pending || this.pending.gen !== gen) return;
      this.pending = null;
      console.warn('[dsh-pet] Не удалось загрузить материал. pet=' + this.pet.id + ' anim=' + next + ': ' + why + ' (Этот переключатель был выпущен)');
      // Квитанция о воспроизведении: Этот сегмент не удалось транслировать → Ответьте правдиво failed (вместо того, чтобы позволить вызывающему абоненту ждать, пока timeout)
      if (playbackId) {
        if (this.playback === playbackId) this.playback = null;
        this.reportPlayback(playbackId, 'failed', why === 'video error' ? 'decode-error' : 'asset-load');
      }
    };
    const loadTimer = window.setTimeout(() => loadGuard('10s тайм-аут'), 10000);
    el.onerror = () => {
      window.clearTimeout(loadTimer);
      loadGuard('video error');
    };
    el.load();
    const onReady = () => {
      el.removeEventListener('loadeddata', onReady);
      window.clearTimeout(loadTimer);
      el.onerror = null;
      if (this.pending && this.pending.gen !== gen) return;
      const old = this.front === 0 ? this.videoA : this.videoB;
      el.classList.add('is-front');
      if (old && old !== el) {
        old.classList.remove('is-front');
        old.onended = null;
        old.pause();
        // Если заменяемый сегмент является сторонним видео по запросу и не завершен → Ответьте правдиво cancelled (Отмечается, когда новое видео по запросу отклонено и принято организатором., 
        // Здесь добавлен щелчок/Перетащите/Мысли/Баланс/Рабочий статус/Прерывания, не связанные с запросом, такие как перезапуск простоя). 
        if (this.playback && this.playback !== playbackId) {
          this.reportPlayback(this.playback, 'cancelled', 'superseded');
        }
      }
      this.front = this.front === 0 ? 1 : 0;
      this.pending = null;
      this.playback = playbackId || null;
      el.style.transform = S.petTransform({ facing: this.facing, tiltDeg: this.tiltDeg });
      el.play()
        .then(() => {
          // Только play() Обналичивание означает, что картина действительно началась. (loadeddata означает только декодируемый)
          if (playbackId) this.reportPlayback(playbackId, 'playing');
        })
        .catch(() => {
          // Автовоспроизведение отклонено / Элемент не воспроизводится: Ответьте правдиво failed, Не менять управление воспроизведением
          if (!playbackId) return;
          if (this.playback === playbackId) this.playback = null;
          this.reportPlayback(playbackId, 'failed', 'play-rejected');
        });
      // Нажмите 2 Q бомба: Подождите, пока новая анимация не появится на месте, прежде чем нажимать (Нажат первый кадр новой анимации щелчка., Совместимо с браузером)
      if (this.pendingSquash) {
        this.pendingSquash = false;
        this.startSquash(el);
      }
      if (this.pendingMove) this.startMoveDrive(el);
    };
    el.addEventListener('loadeddata', onReady);
    if (el.readyState >= 2) onReady();
  },

  /**
   * Сегмент цикла получен ended: Вернитесь к исходной точке, чтобы продолжить трансляцию. 
   *
   * Сегмент цикла не должен иметь ended; , указывающее на то, что материал обрезан или декодирование заканчивается раньше времени., Изображение остановилось на последнем кадре. 
   * Не менять источник: Смена источника перестроит всю цепочку воспроизведения., Стоимость выше, также может быть усечено снова в том же месте. 
   */
  restartLoop(el) {
    el.currentTime = 0;
    void el.play().catch(() => {});
  },

  playOnce(name, playbackId, url) {
    this.switchTo(name, true, playbackId, url);
  },

  // Непосредственно транслировать внешний адрес. Один метод, Не использовать повторно onMenuAction: Этот набор представляет собой семантику меню. (Тип текста принудительное зеркальное отображение влево
  // Исправление 2, Мобильный класс, идущий в реальном перемещении), Голые адреса не имеют этих атрибутов. Здесь нужно только один раз прекратить роуминг и сменить источник, Возврат к обычной цепочке анимации после воспроизведения; 
  // Сам адрес также Ключ защиты от дублирования и идентификация журнала pending Валера 170. 
  playUrlOnce(url, playbackId) {
    this.stopMove();
    this.playOnce(url, playbackId, url);
  },

  /**
   * Занять замок: заморозить / Оттепель (Тот же набор семантики, что и у браузера). 
   *
   * Блокирует только четыре объекта во время периода заморозки., И оба находятся на стороне рендеринга: Случайная цепочка, Текущая анимация собственной трансляции (Приостановить кадрирование), Автоматически полученный баланс по сравнению с
   * Рабочие характеристики состояния (См. events.js Валера onBalanceTick / onWorkTick / showBalanceNotice), Задачи на экране
   * Пузырь состояния (Закройте блокировку, когда она вступит в силу, Разморозка не заполняет свет). 
   * Явная директива (say / anim / position / throw)Никакой блокировки вообще——Именно это и призвана защищать оккупация.. 
   */
  applyFreeze(next) {
    if (this.frozen === next) return;
    this.frozen = next;
    const el = this.front === 0 ? this.videoA : this.videoB;
    const stamp = '[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' pet=' + this.pet.id;
    if (next) {
      // Остановить текущий сегмент: Организатор не может остановить видео, Полную неподвижность можно выполнить только на стороне рендеринга; Просто заблокировать случайный вход в цепочку недостаточно, 
      // Эта запись не будет вызываться до завершения анимации.. 
      this.stopMove();
      if (el) el.pause();
      // Квитанция о воспроизведении: Freeze прервал стороннюю трансляцию по запросу. → Ответьте правдиво cancelled, вместо того, чтобы оставить его висеть Вызывающая сторона playing
      //  (зависнуть wait=ended будет напрасно ждать timeout). Оттаять и вернуться назад idle/Восстановить снаряжение, не заберет это обратно. 
      // Сначала очистите this.playback Пожаловаться еще раз, Во избежание последующих изменений источника он будет рассматриваться как«был удален»Пожаловаться еще раз 2. 
      const interrupted = this.playback;
      if (interrupted) {
        this.playback = null;
        this.reportPlayback(interrupted, 'cancelled', 'frozen');
      }
      // Пузырь состояния задачи: Закройте блокировку, как только она вступит в силу., Разморозка не заполняет свет
      if (this.workTimer !== null) window.clearTimeout(this.workTimer);
      this.workTimer = null;
      this.workOn = false;
      this.renderBubble();
      console.log(stamp + ' Блокировка оккупации вступает в силу: заморозить (Случайная остановка цепочки + Текущая анимация приостановлена + Пузырь состояния задачи закрыт.)');
      return;
    }
    console.log(stamp + ' Разблокировка блокировки захвата: восстановить');
    // Оттепель: Сначала будет получено положение для сна. (Стоп-кадр, только пауза, Источник не изменен, Просто продолжайте трансляцию), Во-вторых, битовый цикл возврата не окончательного рабочего состояния, 
    // В противном случае возврат idle один раз 2, Закончил handleEnded Получить случайную цепочку. 
    if (this.resumeSleepAnim()) return;
    if (this.resumeWorkStatusAnim()) return;
    if (this.animations.idle.length) this.playOnce(S.pick(this.animations.idle, this.anim));
  },

  /**
   * Листья замка → заморозить / Оттепель. 
   *
   * expiresAt прошло = Нет блокировки: Несвежие листья, полученные после перезагрузки окна, должны оцениваться таким образом, Не могу просто посмотреть locked. 
   * Хост не переходит к делу«Блокировка исчезла», Так что здесь вы можете регулярно отменять его, Оба конца«В точку»Следовательно, то же происхождение. 
   */
  setLock(state) {
    if (this.lockTimer !== null) {
      window.clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    const expiresAt = state && state.locked === true ? state.expiresAt : 0;
    this.applyFreeze(expiresAt > Date.now());
    if (expiresAt <= Date.now()) return;
    this.lockTimer = window.setTimeout(
      () => {
        this.lockTimer = null;
        this.applyFreeze(false);
      },
      Math.max(0, expiresAt - Date.now()),
    );
  },

  /**
   * спящие листья → Иди спать / просыпайся 2 (и setLock Тот же стиль 2: Распознавать только значения в листьях, Не писать в ответ). 
   *
   * Три имени выбираются хостом, Он будет транслироваться здесь без повторения вызова.——Выбор вручную приведет к трансляции разных наборов на обоих концах. (Приседание и сон, Просыпайтесь, лёжа на животе.). 
   * Не очищайте сон сразу после пробуждения.: `end` Его нужно воспроизвести еще раз, Очистка состояния и возврат к случайной цепочке присутствуют handleEnded Концовка 3. 
   * @param state - `{ sleeping: true, start, loop, end }` или `{ sleeping: false }`. 
   */
  setSleep(state) {
    if (!state) return;
    const stamp = '[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' pet=' + this.pet.id;
    if (!state.sleeping) {
      // Не сплю: Пробуждение — это идемпотентная операция. (Повторяющиеся листья, Старый хост, или разбудите бодрствующего питомца)
      if (!this.sleeping || this.sleepPhase === 'end') return;
      // Пробуждение при переходе в сон: Отмените это время, чтобы поспать, Не транслируется«Вставай»——Он действительно не спал. 
      // Здесь не меняется источник: Путь клика был передан сам по себе. Нажмите, чтобы ответить.; Текущий, когда меню просыпается«Старт 3»После воспроизведения он естественным образом вернется к случайной ссылке.. 
      if (this.sleepPhase === 'start') {
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        console.log(stamp + ' Засыпание было прервано: Прекратить трансляцию');
        return;
      }
      this.sleepPhase = 'end';
      this.stopMove();
      this.playOnce(this.sleepSet.end);
      console.log(stamp + ' просыпайся 2: трансляция 2 ' + this.sleepSet.end + ' один раз 3');
      return;
    }
    // уже спит (Хан сейчас играет Переходная часть«Вставай»Валера 171): Повторяющиеся листья не воспроизводятся повторно, Сохранить исходный набор
    if (this.sleeping) return;
    this.sleeping = true;
    this.sleepSet = { start: state.start, loop: state.loop, end: state.end };
    this.sleepPhase = 'start';
    this.stopMove();
    // Тот же калибр, что и у занятого замка: Закрывайте всплывающее окно статуса задачи, когда ложитесь спать. (Не светлеет при пробуждении, Прежде чем выполнять выравнивание, дождитесь следующего изменения статуса.)
    if (this.workTimer !== null) window.clearTimeout(this.workTimer);
    this.workTimer = null;
    this.workOn = false;
    this.renderBubble();
    this.playOnce(state.start);
    console.log(stamp + ' Иди спать: ' + state.start + ' → ' + state.loop);
  },

  /**
   * Запрос на сон / просыпайся 4: Отправлять только запросы, Экран и т. д. sleep Листья не двигаются, пока не вернутся обратно (Три имени выбираются хостом). 
   *
   * Нажмите, чтобы поделиться этим путем с помощью контекстного меню.; Ошибка входа только при входе, Нет всплывающих окон——Действия меню не должны отвлекать пользователя. 
   * @param action - `'sleep'` = Иди спать 2, `'wake'` = просыпайся 4. 
   */
  postSleepAction(action) {
    const route = action === 'wake' ? '/wake' : '/sleep';
    S.postAction(BASE + route + '?pet=' + encodeURIComponent(this.pet.id)).then((ok) => {
      if (!ok) console.error('[dsh-pet] ' + (action === 'wake' ? 'просыпайся 4' : 'Иди спать') + 'Запрос не удался pet=' + this.pet.id);
    });
  },

  // Цепочка анимации (Чистая логика в shared)
  playIdle() {
    // Занять замок: Никакого броска кубиков, пока действует блокировка. Это единственный вход в случайную цепочку (Не пойдет, пока анимация не закончится), Случайная анимация всего из одного предложения, 
    // Произвольная остановка рулевого управления при автономном движении.——Питомец остановился на последнем кадре, Дождитесь следующей инструкции от держателя замка. (Иди 2 /anim, Здесь не прохожу). 
    if (this.frozen) return;
    // спать: Вся случайная цепочка остановилась——Никакого броска кубиков, Не ходи один, Не меняйте направление самостоятельно. При пробуждении 2 setSleep Играйте первым end, 
    // Закончил handleEnded Выйдите из режима сна и вернитесь сюда. (В то время sleeping было 2 false). 
    if (this.sleeping) return;
    this.stopMove();
    const { animations, animationWeights } = { animations: this.animations, animationWeights: this.weights };
    const roll = Math.random();
    // Привязка к домашним животным: При броске кубика«ход / Переместить 2»Двухуровневая кнопка веса 0 Рассчитать 3, Случайные цепочки больше не позволяют домашним животным поворачиваться или уходить самостоятельно.; 
    // Меню по запросу и /anim Не ходи сюда, не затронуто. 
    const k = S.rollKind(roll, animationWeights, { fixed: this.pet.fixedEnabled });
    let next;
    if (k === 'idle') {
      next = S.pick(animations.idle, this.anim);
    } else if (k === 'turn') {
      next = S.pick(animations.turn, this.anim);
    } else if (k === 'move') {
      const moved = this.tryMove();
      if (moved === false) {
        const act = S.pickCategoryAction(animations.categories, animations.idle, this.facing, this.anim);
        next = act.name;
      } else if (typeof moved === 'string') {
        next = moved;
      } else {
        // Переезд уже ведется: Воспроизвести текущую анимацию., Никаких дополнительных настроек (Никогда не загружать несуществующие действия)
        this.playOnce(this.anim);
        return;
      }
    } else {
      const act = S.pickCategoryAction(animations.categories, animations.idle, this.facing, this.anim);
      next = act.name;
    }
    this.playOnce(next);
  },

  handleEnded() {
    // Квитанция о воспроизведении: Видео на стойке регистрации действительно закончилось → Ответьте правдиво ended. прежде чем перетащить охранника——«Готово 2»— это свершившийся факт, 
    // Защитник перетаскивания управляет продвижением цепочки анимации., не должно влиять на точность получения. 
    if (this.playback) {
      const done = this.playback;
      this.playback = null; // Сначала очистите, а затем сообщите: Последующий обмен источниками цепочки не следует рассматривать как«Прервано»
      this.reportPlayback(done, 'ended');
    }
    // спать: Продвижение цепочки анимации возвращается в спящий конечный автомат (start Закончено 2 → loop; end Закончено 2 → Очистить состояние и вернуться к случайной цепочке). 
    // прежде чем перетащить охранника: Перетаскивание во время сна не меняет анимацию., Фототрансляция позы во время сна, start После трансляции необходимо обрезать как обычно loop, В противном случае, если вы отпустите его, он остановится на последнем кадре.. 
    // Эти ветки все заранее return, Отдых ended Логика (Ротация событий, Изменение ориентации, Случайная цепочка)Никогда не выполнять, если остановлено. 
    if (this.sleeping) {
      const set = this.sleepSet;
      if (set && this.sleepPhase === 'start') {
        this.sleepPhase = 'loop';
        // Секция цикла: loop=true; В случае продвижения материала ended, restartLoop Возобновить трансляцию на месте, Не вхожу handleEnded. 
        this.switchTo(set.loop, false);
        return;
      }
      if (this.sleepPhase === 'end') {
        // Проснись и закончи.: Сначала очистите состояние сна, а затем вернитесь к случайной цепочке, Иначе playIdle будет заблокирован собственным контролем доступа
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        this.playIdle();
        return;
      }
      // loop Дуань не должен был ended; Мне действительно объяснили, что стойка регистрации занята другими аниматорами. (Локальное меню по запросу)Понравилось, Вернитесь в положение для сна., Не останавливайтесь на последнем кадре
      if (set && this.anim !== set.loop) {
        this.switchTo(set.loop, false);
      }
      return;
    }
    if (this.dragState.active) return;
    // Занять замок: Цепочка анимации не будет продвигаться вперед во время периода заморозки., Анимация события остановится на последнем кадре после воспроизведения.. Следующие каналы изменят источник воспроизведения, 
    // И читают в реальном времени Система контроля доступа workState, и workTick Не актуально 2, onWorkTick не может остановить это——Особенно«Анимация события завершена
    // Восстановить снаряжение»: Каждый раз, когда держатель замка отбрасывает anim пузыри, После завершения анимации разговора снова щелкните анимацию рабочего состояния.. 
    // Квитанция о воспроизведении указана выше., не затрагивается этой строкой. 
    if (this.frozen) return;
    const { animations } = { animations: this.animations };
    // Анимация события завершена: Ответить idle (и drag/clicks Та же ветка, Не вводите случайную цепочку); Пузыри исчезают автоматически по таймеру, Отделение от анимации
    const isEvent = S.isEventAnim(animations.events, this.anim);
    if (isEvent) {
      // Рабочее состояние нескольких возможных передач: Автоматический переход к следующему кандидату после воспроизведения раздела, Долгосрочный статус не повторяется ни в одном сегменте; Только неконечный поворот шестерни, 
      // Финальное состояние будет воспроизводиться до тех пор, пока оно не завершится.; Единственный кандидатный механизм определяется выражением loop бесконечный цикл (Обычно не срабатывает ended, Не могу сюда попасть). 
      const nonTerminal = this.workState && this.workState !== 'success' && this.workState !== 'error';
      const nextWork = nonTerminal ? S.nextWorkStatusAnim(animations.events?.workStatus ?? [], this.anim) : null;
      if (nextWork !== null) {
        console.log(
          '[dsh-pet] ' +
            new Date().toTimeString().slice(0, 8) +
            ' pet=' +
            this.pet.id +
            ' workStatus Внутренняя ротация: ' +
            this.anim +
            ' -> ' +
            nextWork,
        );
        this.playOnce(nextWork); // Продолжить игру еще раз (once=true)→ ended Еще раз повернуть
        return;
      }
      // Нет 2 workStatus Анимация события (Баланс/Мысли)Закончено 2: workStatus Еще не окончательное состояние → Немедленно возобновить анимацию цикла передач., 
      // Не вводите случайную цепочку (Статус не изменяется во время длительного события, Случайная цепочка будет транслироваться до тех пор, пока состояние не переключится, а затем будет возвращено обратно.)
      if (this.resumeWorkStatusAnim()) return;
      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));
      return;
    }
    if (animations.turn.includes(this.anim)) {
      const next = this.facing === 'left' ? 'right' : 'left';
      this.facing = next; // Синхронизировать сейчас: перевернуто pickNext Фильтр с новой ориентацией noMirror
    }
    if (
      animations.drag.includes(this.anim) ||
      animations.clicks.includes(this.anim) ||
      (animations.impacts ?? []).includes(this.anim)
    ) {
      // Интерактивная анимация завершена.: workStatus Восстановление цикла состояния, когда оно не находится в конечном состоянии, В противном случае возврат idle (Та же семантика, что и в браузере)
      if (this.resumeWorkStatusAnim()) return;
      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));
      return;
    }
    this.playIdle();
  },

  // Взаимодействие/После воспроизведения анимации события рабочее состояние восстанавливается и цикл переключения передач возобновляется.: Нефинальное состояние → Перевыбрать анимацию в соответствии с текущей передачей (Избегать текущего сегмента); 
  // Окончательное состояние/бездействие → false Не вступаю во владение, Вызывающий абонент следует исходной логике. 
  resumeWorkStatusAnim() {
    // Занять замок: В период заморозки по этому пути нельзя вернуться к анимации рабочего состояния.——Читается в реальном времени workState, и workTick Не актуально 2, 
    // Каждый раз, когда держатель замка отбрасывает anim пузыри, Вы придете сюда после того, как закончится анимация разговора.. Путь размораживания — первый frozen=false Отрегулируйте еще раз. 
    if (this.frozen) return false;
    // спать: Автоисточник не управляет анимацией——Весь цикл позы сна возвращается в конечный автомат сна., Просыпайтесь end Возврат к случайной цепочке после трансляции. 
    if (this.sleeping) return false;
    const state = this.workState;
    if (!state || state === 'success' || state === 'error') return false;
    const pool = this.animations.events?.workStatus;
    if (!pool || pool.length === 0) return false;
    const idx = S.WORK_STATUS_INDEX[state];
    const slot = pool[idx];
    if (slot === undefined) return false;
    const name = S.pickSlot(slot, this.anim); // Избегайте воспроизведения анимации в данный момент (Избегайте последовательных повторений)
    console.log(
      '[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' pet=' + this.pet.id + ' Возобновить анимацию рабочего состояния: ' + name,
    );
    const rotating = Array.isArray(slot) && slot.length > 1;
    if (rotating)
      this.playOnce(name); // Несколько кандидатов: Закончил handleEnded Вращение
    else this.switchTo(name, false); // Единый кандидат: бесконечный цикл
    return true;
  },

  // Воспроизвести фрагмент, который был заморожен и поставлен на паузу во время сна. (Только заморозка pause, Не менять источник, Просто продолжайте вещание на месте, start Вы все равно можете выйти после игры handleEnded). 
  // Не вернется в сон false, Разрешить вызывающему абоненту продолжить исходный путь восстановления.. 
  resumeSleepAnim() {
    if (!this.sleeping) return false;
    const el = this.front === 0 ? this.videoA : this.videoB;
    if (el) el.play().catch(() => {});
    return true;
  },

  // Роуминг (rAF драйвер, Начало и конец анимации leadSec/tailSec Оставайтесь неподвижными несколько секунд; Геометрия в shared/planMove). 
  // preferredName Исправлено использование этой анимации при переходе. (Анимация меню по требованию для мобильных устройств), В противном случае он выбирается случайным образом в соответствии со случайной цепочкой.. 
  tryMove(preferredName, playbackId) {
    if (this.moveRef !== null || this.pendingMove || this.throwRef !== null) return true;
    const moves = this.animations.moves;
    const actions = moves.actions;
    if (!actions.length) return false;
    const chosen = preferredName
      ? actions.find((a) => a.name === preferredName) || null
      : actions[Math.floor(Math.random() * actions.length)];
    if (!chosen) return false;
    const mp = Object.assign({}, moves.default, chosen.params || {});
    // Ориентация → Направление ходьбы: Просмотр только текущего facing. turn Направление будет синхронизировано сразу после воспроизведения, Так что здесь мы больше не можем этого делать XOR Исправление 2, 
    // В противном случае направление будет изменено еще раз. (Зеркало справа, Люди идут налево). 
    const dir = this.facing === 'right' ? 1 : -1;
    const W = VIEW.w;
    const H = VIEW.h;
    const distScale = this.size / S.PET_REF_WIDTH;
    const cx = this.currentCenterX();
    const cy = this.currentCenterY();
    // Точка приземления определяется монитором: По умолчанию — объединение (Можно кататься по экрану., Но вы не можете войти в дыру в окружающем прямоугольнике). confineToScreen При включении 2
    // Просто нажмите на экран, где в данный момент находится питомец, чтобы определить, Шов экрана действует как стена, похожая на полость., Отменить шаг, который напрямую пересекает границу.. Бросок — это покадровая граница физики., 
    // Роуминг – это единоразовый план приземления., Нет семантики отказов; Когда питомец падает в яму resolveRect Возьмите ближайший экран, Все еще могу ходить. 
    const wanderArea = this.confineToScreen ? S.resolveRect(AREAS, cx, cy) : null;
    const plan = S.planMove({
      cx,
      cy,
      W,
      H,
      dir,
      minDist: mp.minDist * distScale,
      maxDist: mp.maxDist * distScale,
      margin: mp.margin, // То же, что и position() Валера marginX/marginY: Значения конфигурации больше не умножаются на scale
      halfW: this.halfW,
      sideAllow: this.sideAllow,
      areas: wanderArea ? [wanderArea] : AREAS,
    });
    if (!plan) return false;
    this.pendingMove = { ...plan, dir, leadSec: mp.leadSec, tailSec: mp.tailSec };
    this.switchTo(chosen.name, true, playbackId);
    return chosen.name;
  },
});
