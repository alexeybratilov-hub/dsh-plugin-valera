/**
 * наклон полета: Преобразовать скорость в угол тела., написал на стойку регистрации видео transform вкл.. 
 *
 * Изоморфен драйверу наклона половины браузера.: Формула угла, Возьмите как прямой угол стоя, так и кривую обратного выравнивания. shared-core, 
 * Единственная разница между двумя концами — это датчик.——На рабочем столе нет гироскопа, Гравитация всегда вертикальна, Правильный угол в положении стоя всегда 0°. 
 * Не несет ответственности за местоположение (драйвер возврата)и сквош (Возврат 4 startSquash): Напишите в трёх местах transform Пошли все S.petTransform, 
 * Кто напишет, приведёт актуальный ракурс, Иначе тот, кто напишет позже, сотрет наклон.. 
 * Инвариант: Не более одного обратного кадра одновременно; Сжатие записи покадрово transform В течение этого периода этот модуль записывает только угол, Не писать стиль. 
 * @module dsh-pet/runtime/electron-helper/sprite-tilt
 */
'use strict';

Object.assign(PetSprite.prototype, {
  /** Видеоэлемент переднего плана: A/B Возьмите любой слот в эфире.  */
  tiltTarget() {
    return this.front === 0 ? this.videoA : this.videoB;
  },

  /** Встаньте под прямым углом (°): Направьте голову в противоположную сторону силы тяжести.. Гравитация рабочего стола всегда вертикальная., Так всегда 0°.  */
  uprightTiltDeg() {
    const gravity = (this.physics && this.physics.gravity) || 0;
    return S.uprightTiltDeg(0, gravity);
  },

  /** Напишите наклон: Сжатие прерывается при покадровой записи одного и того же свойства., Подождите, пока появится кнопка кадра this.tiltDeg Поднимите это.  */
  applyTilt(deg) {
    this.tiltDeg = deg;
    if (this.squashRef !== null) return;
    const el = this.tiltTarget();
    if (!el) return;
    el.style.transform = S.petTransform({ facing: this.facing, tiltDeg: deg });
  },

  /**
   * Обновление отношения на каждом кадре полета. 
   *
   * @param {number} vx - Горизонтальная скорость (px/s). 
   * @param {number} vy - Вертикальная скорость (px/s). 
   * @param {boolean} resting - Физика признана стационарной; Измените значение на true, если оно истинно., В противном случае угол берется строго по вектору скорости. 
   */
  updateTilt(vx, vy, resting) {
    // выключить: Поза всегда вертикальная., Изменения конфигурации вступят в силу после следующего сохранения и перезагрузки.. 
    if (this.physics && this.physics.flightTilt === false) {
      this.stopTilt();
      this.applyTilt(0);
      return;
    }
    // Скорость в состоянии покоя — это просто шум (Нажмите на поверхность, Скорость близка к нулю), Выбор углов в соответствии с направлением приведет к случайному перевороту.. 
    if (resting) {
      this.recoverTilt();
      return;
    }
    this.stopTilt();
    this.applyTilt(S.flightTiltDeg(vx, vy));
  },

  /** Легко вернитесь на станцию под прямым углом после приземления или неподвижного состояния.; Никаких побочных эффектов при возвращении в центр или на место..  */
  recoverTilt() {
    if (this.tiltRef !== null) return;
    if (this.tiltDeg === this.uprightTiltDeg()) return;
    const token = ++this.tiltToken;
    this.tiltLast = performance.now();
    const step = () => {
      if (this.tiltToken !== token) return;
      const now = performance.now();
      const dt = Math.min((now - this.tiltLast) / 1000, S.MAX_STEP_DT);
      this.tiltLast = now;
      const target = this.uprightTiltDeg();
      this.applyTilt(S.easeTiltDeg(this.tiltDeg, target, dt));
      if (this.tiltDeg === target) {
        this.tiltRef = null;
        return;
      }
      this.tiltRef = requestAnimationFrame(step);
    };
    this.tiltRef = requestAnimationFrame(step);
  },

  /** Отменить возврат к обычному кадру: Используется при повторном взлете., Не позволяйте старой кривой оттягивать угол назад.  */
  stopTilt() {
    this.tiltToken++;
    if (this.tiltRef !== null) {
      cancelAnimationFrame(this.tiltRef);
      this.tiltRef = null;
    }
  },
});
