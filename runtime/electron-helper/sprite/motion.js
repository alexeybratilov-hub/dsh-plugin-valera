/**
 * Движение: Перетащите и следуйте, Бросок, Команда позиционирования и Q Цикл выдавливания кадра. 
 *
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * Каждый драйвер знает только свой собственный дескриптор кадра и номер поколения.; Остановка определяется вызывающим абонентом, Никаких взаимных import. 
 * @module dsh-pet/runtime/electron-helper/sprite-motion
 */
'use strict';

Object.assign(PetSprite.prototype, {
  startMoveDrive(el) {
    const pm = this.pendingMove;
    if (!pm || this.moveRef !== null) return;
    this.pendingMove = null;
    const { startRatio, startYRatio, targetRatio, leadSec, tailSec } = pm;
    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 10.09;
    const travelWindow = Math.max(0.1, duration - leadSec - tailSec);
    const token = ++this.moveToken;
    const W = VIEW.w;
    const H = VIEW.h;
    const step = () => {
      if (this.moveToken !== token) return;
      const t = el.currentTime || 0;
      let ratioX;
      if (t <= leadSec) ratioX = startRatio;
      else if (t >= duration - tailSec) ratioX = targetRatio;
      // Интерполировать в соответствии с запланированной точкой приземления вместо dir × расстояние Знак должен сохраняться, если: minDist/maxDist отрицательно., 
      // В противном случае планируйте налево, Двигайтесь направо, После ходьбы вернитесь в исходное направление.. 
      else ratioX = startRatio + (targetRatio - startRatio) * ((t - leadSec) / travelWindow);
      // Окно перемещено (Домашнее животное следует за ограничивающей рамкой); Смещение тела внутри окна определяется выражением sendBounds Рассчитано в соответствии с условиями зажима
      this.sendBounds(ratioX * W - this.halfW, startYRatio * H - this.halfH);
      if (t < duration - tailSec) {
        this.moveRef = requestAnimationFrame(step);
      } else {
        this.moveRef = null;
        this.customPos = { rx: targetRatio, ry: startYRatio };
      }
    };
    this.moveRef = requestAnimationFrame(step);
  },

  stopMove() {
    this.pendingMove = null;
    this.moveToken++;
    if (this.moveRef !== null) {
      cancelAnimationFrame(this.moveRef);
      this.moveRef = null;
    }
    // Пружина команды положения также движется автономно.: Остановитесь, когда перестанете идти., В противном случае две системы движения изменят положение окна одновременно.. 
    this.stopPosFollow();
  },

  // Физика перетаскивания (Пружинный последователь + выбросить + Отскок гравитации)
  stopDragFollow() {
    this.dragFollowToken++;
    if (this.dragFollow !== null) {
      cancelAnimationFrame(this.dragFollow);
      this.dragFollow = null;
    }
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
  },

  /** rAF Следовать 2: Окно движется к цели перетаскивания, Сглаживание высокочастотного джиттера. Пружина с чрезмерным демпфированием по умолчанию (Просто небольшая задержка с ответом); 
   *  physics.dragSpring для Возвращается, когда false меняется на жесткое после——Непосредственно придерживайтесь цели в каждом кадре.  */
  startDragFollow() {
    if (this.dragFollow !== null) return;
    const token = ++this.dragFollowToken;
    const springFollow = this.physics.dragSpring !== false; // Отсутствует ключевая пружина: Поведение старой конфигурации не изменилось.
    let last = performance.now();
    const step = () => {
      if (this.dragFollowToken !== token) return;
      const target = this.dragTarget;
      if (!target) {
        this.dragFollow = null;
        return;
      }
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      const vel = this.dragVel;
      let x = this.pos.x;
      let y = this.pos.y;
      if (springFollow) {
        vel.vx = S.springStep(vel.vx, x, target.x, dt, this.physics.throwPower);
        vel.vy = S.springStep(vel.vy, y, target.y, dt, this.physics.throwPower);
        x += vel.vx * dt;
        y += vel.vy * dt;
      } else {
        x = target.x;
        y = target.y;
      }
      this.sendBounds(x, y); // Окно перемещено (this.pos Обновления в реальном времени); Смещение тела определяется выражением sendBounds Единый расчет
      this.dragFollow = requestAnimationFrame(step);
    };
    this.dragFollow = requestAnimationFrame(step);
  },

  /** Хватит бросаться (Оказавшись в воздухе/Нажмите меню/Возвращаясь домой, замрите на текущей точке приземления.). должно быть очищено одновременно throwState——Иначе«Возьмите его и аккуратно положите»
   *  Последняя скорость полета останется, При нажатии на неподвижный питомец ошибочно принимается за летающего..  */
  stopThrow() {
    this.throwToken++;
    if (this.throwRef !== null) {
      cancelAnimationFrame(this.throwRef);
      this.throwRef = null;
    }
    this.throwState = null;
    // При заземлении тело все еще может наклоняться.: Переход на смягчение, Не возвращайтесь в вертикальное положение.. 
    this.recoverTilt();
  },

  /**
   * Анимация удара: Коммутатор и пул готовы, Скорость превышает пороговое значение, И случайный сегмент воспроизводится, когда анимация удара в данный момент не воспроизводится.. 
   *
   * Возврат напрямую при воспроизведении: Последовательные удары по стене, а затем по земле не прерывают предыдущий абзац.; 
   * Установлено то же происхождение, что и браузер (S.impactAnimReady). 
   */
  playImpactAnim(speed) {
    if (!this.animations) return;
    // Не играть во время сна: и перетащите/Тот же уровень, что и анимация в режиме ожидания., В противном случае поза для сна будет изменена., Машина состояния сна не восстанавливается сама по себе.. 
    const enabled = !this.sleeping && !(this.physics && this.physics.impactAnimEnabled === false);
    if (!S.impactAnimReady(this.animations.impacts, enabled, this.anim, Number(speed) || 0)) return;
    this.playOnce(S.pick(this.animations.impacts));
  },

  /** бросок диска: Гравитация + Отскок края + Трение пола, Напишите после заселения customPos */
  startThrow(px, py, vx, vy) {
    this.stopDragFollow();
    this.stopMove();
    // граница = Объединение рабочей области: Полость — это стена, Шов экрана не является стеной (Прыгание между экранами осталось прежним). confineToScreen Изменение режима блокировки при открытии
    // Отпустите экран, на котором вы находитесь в данный момент., Нет пересдачи во время полета; relayout При изменении количества экранов throwStepRegion Возврат без блокировки. 
    const lockScreen = this.confineToScreen ? S.screenOfBox(this.throwSpaceOf(), px, py) : -1;
    const token = ++this.throwToken;
    let state = { x: px, y: py, vx, vy };
    let last = performance.now();
    let prevGrounded = false; // Посадка 2 Q бомба: Только в воздухе→Кадр перехода земли срабатывает один раз
    let collided = false; // В этот кадр попал другой питомец: Скорость была переписана., atRest не отображает текущий статус
    const step = () => {
      if (this.throwToken !== token) return;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const fallingVy = state.vy; // Вертикальная скорость до интегрирования в этом кадре (Положительный=местонахождение): Это скорость приземления.
      // Получить каждый кадр: Когда дисплей меняется relayout() аннулирует кеш, res.screen должно соответствовать этой копии
      const sp = this.throwSpaceOf();
      // Интеграл подразделения на уровне кадра (То же уменьшение исходного кода со стороны браузера): Сохраните влияние и преимущества предыдущего подэтапа., Избегайте попадания на последний подшаг после отскока от края.. 
      const res = S.throwFrameRegion(state, dt, sp, this.physics, lockScreen);
      state = { x: res.x, y: res.y, vx: res.vx, vy: res.vy };
      this.throwState = state;
      // Столкновение между домашними животными (Валера 120 petCollision Включите): Нанесение ударов по другим домашним животным во время полета → Отскок импульса
      collided = false;
      if (this.physics && this.physics.petCollision) {
        const myBody = S.bodyPixelBox({ x: state.x, y: state.y, size: this.size, bottomPad: this.bottomPad });
        for (const pid of Object.keys(this.others)) {
          const o = this.others[pid];
          if (!o || !o.size) continue;
          const otherBody = S.bodyPixelBox({ x: o.x, y: o.y, size: o.size, bottomPad: o.bottomPad });
          if (!S.rectsOverlap(myBody, otherBody)) continue;
          const hit = S.collidePet(
            { x: state.x, y: state.y, vx: state.vx, vy: state.vy, size: this.size },
            { x: o.x, y: o.y, vx: o.vx, vy: o.vy, size: o.size },
          );
          if (hit) {
            collided = true;
            // Летающая вечеринка: Нажмите на результат импульса, чтобы продолжить подпрыгивание.; Группа, подвергшаяся нападению: Основной процесс переходит к целевому окну → целевое окно startThrow
            state.vx = hit.fvx;
            state.vy = hit.fvy;
            this.throwState = state;
            // Столкновение установлено: Выполнить анимацию столкновения с обеих сторон. (Каждый судит в соответствии со своим порогом скорости и статусом воспроизведения.)
            this.playImpactAnim(hit.impactSpeed);
            if (window.petBridge && window.petBridge.reportCollide) {
              // Начальная скорость пораженной стороны одинакова broker Протокол физических пикселей: ×scale; impact Разрешить целевому окну также воспроизводить анимацию воздействия
              window.petBridge.reportCollide(pid, toScreen(hit.hvx), toScreen(hit.hvy), true);
            }
            break; // Обрабатывать только одно столкновение за кадр (Избегайте дрожания цепного триггера)
          }
        }
      }
      this.sendBounds(res.x, res.y);
      // Наклон тела: При движении строго следуйте вектору скорости, Возврат к нормальному состоянию после остановки. Кадр, скорость которого была переписана в результате столкновения, по-прежнему не учитывается.. 
      this.updateTilt(state.vx, state.vy, res.atRest && !collided);
      // На границе: Скорость превышает пороговое значение, включи, Только когда анимация удара не воспроизводится. (Та же функция определения, что и на стороне браузера)
      if (res.hit !== null) this.playImpactAnim(res.hit.speed);
      // Посадка 2 Q бомба: Триггер один раз, когда этот кадр достигает нижнего предела и не заблокирован; Разблокировать только тогда, когда конец кадра выходит за пределы нижнего края текущего экрана., Бесшовное отображение на разных экранах. floor Никаких случайных прикосновений. 
      const hitFloor = res.contacts.includes('floor');
      const curBounds = sp.bounds[res.screen] || sp.bounds[0];
      const nearFloor = curBounds ? res.y >= curBounds.maxY - 1 : false;
      if (hitFloor && !prevGrounded) {
        const frontEl = this.front === 0 ? this.videoA : this.videoB;
        this.startSquash(frontEl, S.landingSquash(fallingVy));
      }
      prevGrounded = (hitFloor || prevGrounded) && nearFloor;
      if (res.atRest) {
        this.throwRef = null;
        this.throwState = null;
        this.customPos = { rx: (this.pos.x + this.halfW) / VIEW.w, ry: (this.pos.y + this.halfH) / VIEW.h };
        window.__dshPetDebug.lastDragRelease = { x: this.pos.x, y: this.pos.y };
        return;
      }
      this.throwRef = requestAnimationFrame(step);
    };
    this.throwRef = requestAnimationFrame(step);
  },

  // Местоположение 2 / Команда выброса (POST /position, POST /throw)
  stopPosFollow() {
    this.posFollowToken++;
    if (this.posFollow !== null) {
      cancelAnimationFrame(this.posFollow);
      this.posFollow = null;
    }
  },

  /**
   * Команда позиционирования: Переместите центр питомца в нормализованные координаты. (rx, ry), и customPos Тот же набор семантики. 
   * mode Выберите один из трех: instant Один кадр на месте; spring Пройдите мимо демпфирующей пружины.; line в duration Пройти прямую линию за миллисекунды
   *  (duration <= 0 Эквивалент instant). Бесшумно отбросить весь выстрел, пока пользователь нажимает на питомца——Вещи из-под пальцев не должны ускользать. 
   * Нормализованное пространство — это ограничивающий прямоугольник объединения рабочих пространств., Точка приземления будет поймана AREAS Союз (Пусто и недоступно). 
   */
  moveToCenter(rx, ry, mode, duration) {
    if (this.dragState.active) return; // Приоритет взаимодействия с пользователем
    this.stopThrow(); // Сначала возьмите на себя управление явно: Хватит летать и ходить. (stopMove Кстати, остановите последнюю позицию, следующую за)
    this.stopMove();
    // Нормализованное пространство представляет собой охватывающий прямоугольник, Неправильная планировка содержит большие дыры; position() Валера customPos Ветвь нулевой ручки, 
    // Если не закрепить, то координаты, упавшие в дыру, поместят питомца в невидимое место.. Причина, по которой мышь нельзя перетащить туда, не в том, что код блокирует, 
    // Но курсор физически не может покинуть экран.——Интерфейс местоположения должен сам компенсировать эту защиту.: Зажмите центр корпуса, чтобы AREAS Союз. 
    const c = S.clampPointToRegion(AREAS, rx * VIEW.w, ry * VIEW.h);
    // Пропорция после зажима — это то, что нужно записать Значение customPos Валера 169: position() пересчитает положение окна в соответствии с ним. 
    const fx = c.x / VIEW.w;
    const fy = c.y / VIEW.h;
    const px = c.x - this.halfW;
    const py = c.y - this.halfH;
    if (mode === 'instant' || (mode === 'line' && duration <= 0)) {
      this.sendBounds(px, py);
      this.customPos = { rx: fx, ry: fy };
      return;
    }
    const token = ++this.posFollowToken;
    if (mode === 'line') {
      // Анимация строк: Интерполяция в пространстве пикселей——Интерполяция в соответствии с нормализованным соотношением приведет к искажению диагональной линии. (Ограничивающий прямоугольник не является квадратом)
      const fromX = this.pos.x;
      const fromY = this.pos.y;
      const t0 = performance.now();
      const step = () => {
        if (this.posFollowToken !== token) return;
        const p = Math.min((performance.now() - t0) / duration, 1);
        if (p >= 1) {
          // Точное размещение: В конечной точке не остается остаточного отклонения (Пружина заканчивается порогом схождения, Эта ссылка p до 1)
          this.posFollow = null;
          this.sendBounds(px, py);
          this.customPos = { rx: fx, ry: fy };
          return;
        }
        this.sendBounds(fromX + (px - fromX) * p, fromY + (py - fromY) * p);
        this.posFollow = requestAnimationFrame(step);
      };
      this.posFollow = requestAnimationFrame(step);
      return;
    }
    // spring: Чрезмерное демпфирование пружины——Нет времени в пути, Положитесь на суждение о сходимости, чтобы завершить работу самостоятельно.
    let last = performance.now();
    const vel = { vx: 0, vy: 0 };
    const step = () => {
      if (this.posFollowToken !== token) return;
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      let x = this.pos.x;
      let y = this.pos.y;
      vel.vx = S.springStep(vel.vx, x, px, dt, this.physics.throwPower);
      vel.vy = S.springStep(vel.vy, y, py, dt, this.physics.throwPower);
      x += vel.vx * dt;
      y += vel.vy * dt;
      this.sendBounds(x, y);
      // Определение сходимости: Достаточно близко и достаточно медленно → Точно разместите и отправьте. Перетаскивание заканчивается отпусканием указателя, Об этом судите сами. 
      if (Math.abs(px - x) < 0.5 && Math.abs(py - y) < 0.5 && Math.abs(vel.vx) < 1 && Math.abs(vel.vy) < 1) {
        this.posFollow = null;
        this.sendBounds(px, py);
        this.customPos = { rx: fx, ry: fy };
        return;
      }
      this.posFollow = requestAnimationFrame(step);
    };
    this.posFollow = requestAnimationFrame(step);
  },

  /**
   * Команда выброса: угол (степень, 0 = Верно 3, Против часовой стрелки положительное значение)+ Множитель скорости → Начальная скорость 2, Отдайте это startThrow; 
   * Гравитация вниз по течению/Отскок/Трение/Посадка 2 Q бомба/Конфликты между окнами — это все существующее поведение. 
   */
  throwWith(angleDeg, power) {
    if (this.dragState.active) return; // Приоритет взаимодействия с пользователем
    const v = S.throwVelocity(angleDeg, power);
    this.startThrow(this.pos.x, this.pos.y, v.vx, v.vy);
  },

  /** Вызов обратного вызова (Столкновение между окнами broker Вперед): Остановить текущее действие, Брошен из точки удара с новой начальной скоростью. (Полностью повторно использовать существующую физику.) */
  onDeskHit(vx, vy) {
    this.stopMove();
    this.stopDragFollow();
    this.stopThrow();
    this.startThrow(this.pos.x, this.pos.y, vx, vy);
  },

  /** Q Выдавливание пули: Видео на переднем плане сжато по вертикали (Зафиксируйтесь близко к земле, а затем отскочите.), Кривая находится на shared. depth = Диапазон давления
   *   (Нажмите, чтобы закрепить 0.55, Приземление определяется динамически на основе скорости удара.); reduce-motion Валера 166. 
   *  Точка поворота фиксируется в центре элемента., Не трогай transform-origin: «Подошвы ног не двигаются.»автор S.petTransform Валера translateY Компенсация, 
   *  В противном случае, когда точка опоры переключается между центром и подошвой стопы, Скрюченное тело полностью перевернется под подошвами ног, а затем отпрыгнет назад..  */
  startSquash(el, depth = S.SQ_SQUASH) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const token = ++this.squashToken;
    if (this.squashRef !== null) cancelAnimationFrame(this.squashRef);
    const t0 = performance.now();
    const step = () => {
      if (this.squashToken !== token) return;
      const u = Math.min((performance.now() - t0) / S.SQ_DURATION_MS, 1);
      const scale = S.squashScale(u, depth);
      el.style.transform = S.petTransform({ facing: this.facing, tiltDeg: this.tiltDeg, scaleY: scale });
      if (u < 1) {
        this.squashRef = requestAnimationFrame(step);
      } else {
        this.squashRef = null;
        // Восстановить зеркало и текущий наклон. (Если источник был сброшен в течение периода transform, Также на основе этой строки)
        el.style.transform = S.petTransform({ facing: this.facing, tiltDeg: this.tiltDeg });
      }
    };
    this.squashRef = requestAnimationFrame(step);
  },

  stopSquash() {
    this.squashToken++;
    if (this.squashRef !== null) {
      cancelAnimationFrame(this.squashRef);
      this.squashRef = null;
    }
  },

  // Нажмите 2 vs Перетащите (порог/Извлечение смещения/Отпустите кнопку, чтобы вернуться в режим ожидания цикла.; Окно перемещено)
});
