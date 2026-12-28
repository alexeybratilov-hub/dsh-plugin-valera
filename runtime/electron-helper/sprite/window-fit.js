/**
 * Размещение окон и отчетность: Валера 39«Положение основного экрана»преобразовано в прямоугольник окна, Преобразование обрезанной части оконного менеджера в смещение тела, Затем сообщите об этом основному процессу.. 
 *
 * Зажим со всех сторон: Окно останавливается на y=0, Тело опускается в окно, Поля над окном достаточно для пузырьков. 
 * PetSprite автор sprite.js Определение Порядок вставки, Этот файл только добавляет методы к прототипу., должен быть загружен после. 
 * @module dsh-pet/runtime/electron-helper/sprite-window-fit
 */
'use strict';

Object.assign(PetSprite.prototype, {
  /**
   * Допуск за пределы поля: Зона попадания должна выходить как минимум MIN_REACHABLE_PX на экране 2, Остальное можно вывесить за пределы экрана. 
   * и веб-клиент clampReachableBox То же правило: Домашние животные могут тусоваться, Но щелчок правой кнопкой мыши всегда. 
   * вкл./нажмите«Другая сторона зоны поражения»оставайся: При подвешивании сверху нижний край остается слева, При подвешивании снизу верхний край остается слева. 
   */
  reachInset() {
    const hit = this.hitRect;
    const keep = S.MIN_REACHABLE_PX;
    return {
      left: hit.x + hit.w - keep,
      right: this.size - hit.x - keep,
      top: hit.y + hit.h - keep,
      bottom: this.winH - hit.y - keep,
    };
  },

  /**
   * Левое и правое поля, которые будут использоваться в этом окне фрейма.: Не допускайте перекрытия окон«Различные швы масштабирования». 
   *
   * Окно занимает два блока. scaleFactor Разное время работы экрана, Chromium Чтобы выбрать один для всего окна backing scale и внутри группы
   * Последовательное переворот Оконный менеджер, Перепроецировать все окно каждый раз, когда оно переворачивается (Телепорт во все окно, issue #403). Метод заключается в закрытии стороны, обращенной к шву.
   * поле 3, Заставить окно прижиматься к основному корпусу; Сотрудничество fitWindow Зажим 2, Все окно попадает на один экран. 
   * Поле влияет только на пузырьки/Пространство всплывающего окна, доступное для рисования., Удаление не влияет на тело. 
   *
   * @returns Левое и правое поле (px). 
   */
  effectiveSideMargins() {
    const l0 = this.margin.l;
    const r0 = this.margin.r;
    const seams = CONFIG.scaleSeams;
    if (!Array.isArray(seams) || seams.length === 0) return { l: l0, r: r0 };
    const bodyLeft = this.pos.x;
    const bodyRight = this.pos.x + this.size;
    let l = l0;
    let r = r0;
    for (const sx of seams) {
      if (bodyRight <= sx) {
        // Все тело находится на левой стороне шва.: Если поле с правой стороны выходит за шов, Убери это
        if (bodyRight + r > sx) r = 0;
      } else if (bodyLeft >= sx) {
        // Все тело находится на правой стороне шва.: Если левое поле выходит за шов, Убери это
        if (bodyLeft - l < sx) l = 0;
      } else {
        // Тело само пересекает пропасть: Закройте сторону, обращенную к шву., Сделайте окно как можно уже (Пропускная способность ≈ 0.3×Ширина окна), 
        // Зарезервировано на другой стороне, Из-за зажима/Нам тоже нужно на это положиться
        if (bodyLeft < sx) r = 0;
        else l = 0;
      }
    }
    return { l, r };
  },

  /**
   * Рассчитать размещение окна и применить смещение тела на месте; Все смещения sendBounds Идите сюда, кадр за кадром. 
   *
   * @returns Область содержимого окна (Система координат экрана, CSS пикселей)x/y/width/height Смещение от тела внутри окна offsetX/offsetY. 
   */
  fitWindow() {
    const side = this.effectiveSideMargins();
    const width = this.size + side.l + side.r;
    const height = this.winH + this.margin.t + this.margin.b;
    // Зажим рабочей зоны и зажим шва являются взаимоисключающими понятиями.: Оба закрываются в соответствии со своими прямоугольниками., Оверлей вытолкнет основную часть текста из окна. 
    const pin = this.seamPinArea(side);
    const area =
      !pin && CONFIG.isWindowClampedToWorkArea
        ? S.resolveRect(WORK_AREAS, this.pos.x + this.halfW, this.pos.y + this.halfH)
        : undefined;
    // Зажимать всю панель вместо рабочей области: Домашние животные уже могут войти macOS Полоса меню. 
    const fit = S.fitWindowInArea({
      bodyX: this.pos.x,
      bodyY: this.pos.y,
      width,
      height,
      bodyWidth: this.size,
      // Вертикально«Общий рост эльфа» (В комплект входят прозрачные подушечки на подошве.), Не видео кайф: Верхний предел смещения рассчитывается в соответствии с спрайтом, чтобы он соответствовал размеру окна.
      bodyHeight: this.winH,
      insetX: side.l,
      insetY: this.margin.t,
      reach: this.reachInset(),
      area,
      // Зажимайте только тогда, когда окно действительно треснуто (pin), Сохраняйте исходное поведение в обычное время., Избегайте влияния на один экран/Существующее ощущение одновременного масштабирования нескольких экранов
      pin,
    });
    // Скажи правду: Если зажато«Видимая область символов»Окно выхода, Просто верните исходный баланс без зажима. 
    // Целостность ролей имеет приоритет над«Окно не треснуто»——Отрезать половину питомца хуже, чем стряхнуть его. 
    if (pin && this.roleClippedBy(fit.offsetX, width)) {
      const plain = S.fitWindowInArea({
        bodyX: this.pos.x,
        bodyY: this.pos.y,
        width: this.size + this.margin.l + this.margin.r,
        height,
        bodyWidth: this.size,
        bodyHeight: this.winH,
        insetX: this.margin.l,
        insetY: this.margin.t,
        reach: this.reachInset(),
        area,
      });
      this.applyWinOffset(plain.offsetX, plain.offsetY);
      return {
        x: plain.x,
        y: plain.y,
        width: this.size + this.margin.l + this.margin.r,
        height,
        offsetX: plain.offsetX,
        offsetY: plain.offsetY,
      };
    }
    this.applyWinOffset(fit.offsetX, fit.offsetY);
    return { x: fit.x, y: fit.y, width, height, offsetX: fit.offsetX, offsetY: fit.offsetY };
  },

  /**
   * Будет ли такое размещение выталкивать видимую область персонажа за пределы окна- (= Питомца уволили). 
   *
   * Судить по площади попадания, а не по площади тела.: Каждая сторона основного корпуса составляет примерно 0.31×size прозрачный и пустой., Решение по ящику«Обрезать только до прозрачного края»
   * Неправильно оценено«Питомца уволили». 
   * @param offsetX - Горизонтальное смещение тела внутри окна. 
   * @param width - Ширина окна, используемая для этого места размещения.. 
   * @returns Символ слева/Когда правый край выходит за пределы окна, это true. 
   */
  roleClippedBy(offsetX, width) {
    const roleL = offsetX + this.hitRect.x;
    const roleR = roleL + this.hitRect.w;
    return roleL < -0.5 || roleR > width + 0.5;
  },

  /**
   * Если окно охватывает другой шов масштабирования, Возврат к полной панели экрана, где расположен центр тела., Пусть fitWindow Зажмите все окно. 
   *
   * Уменьшение запаса может только сузить диапазон джиттера, Пока окно находится поперек шва, оно все равно будет находиться на поясе., Значит весь экран надо зажать. 
   * @param side - Левое и правое поля действуют в этом кадре (fitWindow Уже рассчитано, Избегайте повторного учета одного и того же правила.). 
   * @returns область зажима; Окно не закрывает пробел, Возвращается, когда в символе не происходит никаких швов или зажимов. undefined (Без зажима). 
   */
  seamPinArea(side) {
    const seams = CONFIG.scaleSeams;
    if (!Array.isArray(seams) || seams.length === 0) return undefined;
    const width = this.size + side.l + side.r;
    const wantX = this.pos.x - side.l;
    const straddles = seams.some((sx) => wantX < sx && wantX + width > sx);
    if (!straddles) return undefined;
    // На каком экране находится центр тела-, Окно остается на всей панели этого экрана. (Содержит полосу меню., и AREAS Разные)
    const center = this.pos.x + this.halfW;
    const cy = this.pos.y + this.halfH;
    const panel = S.rectAtPoint(PANELS, center, cy) || S.resolveRect(PANELS, center, cy);
    if (!panel) return undefined;
    // Предполетная проверка: Будет ли персонаж обрезан, если его зажать-. Если умеешь резать, не зажимай——«Дрожь ушла, но половина питомца отсутствует»Хуже. 
    const x = Math.min(Math.max(wantX, panel.x), Math.max(panel.x, panel.x + panel.width - width));
    if (this.roleClippedBy(this.pos.x - x, width)) return undefined;
    return panel;
  },

  /** Смещение тела внутри окна уменьшается до DOM; Вызывается покадрово, Если значение не меняется, не записывайте стиль..  */
  applyWinOffset(x, y) {
    if (this.winOffset.x === x && this.winOffset.y === y) return;
    this.winOffset.x = x;
    this.winOffset.y = y;
    this.el.style.left = x + 'px';
    this.el.style.top = y + 'px';
    window.__dshPetDebug.winOffset = { x, y };
  },

  /**
   * Сообщать о положении окна и статусе питомца основному процессу: Прочтите эту статью, чтобы узнать, как определить зону попадания и позиции столкновения между окнами. Возвращаемое значение. 
   *
   * @param fit - fitWindow Валера 172. 
   */
  reportWindow(fit) {
    if (!window.petBridge) return;
    // Полный статус после подключения: size/bottomPad Заставить стационарных питомцев регистрироваться в месте столкновения с первого кадра; 
    // vx/vy с текущей скоростью (Значение в реальном времени в реальном времени, Все еще 2/Перетащите = 0), Избегайте остаточной старой скорости после приземления, чтобы помешать инерции столкновения.. 
    const fly = this.throwState;
    window.petBridge.setBounds(
      toScreen(fit.x + VIEW.x),
      toScreen(fit.y + VIEW.y),
      toScreen(fit.width),
      toScreen(fit.height),
      toScreen(this.pos.x), // Верхний левый угол ограничивающей рамки. (Для мест столкновений: Координаты окна ≠ Координаты ограничивающей рамки)
      toScreen(this.pos.y),
      toScreen(this.size),
      toScreen(this.bottomPad),
      fly ? toScreen(fly.vx) : 0,
      fly ? toScreen(fly.vy) : 0,
      // Расстояние от начала окна до начала тела (DIP): Основной процесс соответствующим образом вычисляет зону попадания, Оно больше не всегда равно значению поля.——После фиксации окна
      // Смещение становится больше, можно рассчитать только на основе сообщаемого значения, Невозможно нажать Тело питомца«Ширина окна/4»Реверс (См. spriteHitRect). 
      toScreen(fit.offsetX),
      toScreen(fit.offsetY),
    );
  },
});
