/**
 * Нажмите, чтобы проникнуть в чистое суждение нижнего канала (Нет 3 require electron, может быть node:test Прямая загрузка). 
 * По умолчанию окно имеет полное проникновение., Только обычные ссылки Electron Валера forward Точка входа для хуков мыши., И крючок вставлен Windows будет отключено автоматически
 * ——Плавающее состояние после сбоя, Перетащите, Нет ответа при нажатии или щелчке правой кнопкой мыши.. Этот модуль учитывает только«Должно ли оно быть интерактивным-», Основной процесс отвечает за захват курсора и переворачивание окна.; 
 * Координаты те же DIP (Прямоугольник окна имеет ту же единицу измерения, что и курсор.). 
 * @module dsh-pet/runtime/electron-helper/pointer-target
 */

'use strict';

/** Область попадания тела питомца (Координаты холста, и src/shared/constants.ts Валера HIT_BOX последовательный; Проверка защиты для синхронизации двух устройств) */
const HIT_BOX = { x0: 200, y0: 50, x1: 440, y1: 335 };
/** размер холста анимации: Гаотэй shared Валера CANVAS_H, Куан и sprite.js / shared То же, что и использование литералов 640 (shared Ширина не экспортируется) */
const CANVAS_H = 360;
const STAGE_W = 640;
const FEET_Y = 330;

/**
 * прямоугольник окна → Прямоугольник экрана области попадания на тело питомца. (DIP). 
 *
 * Валера 143 = Ограничивающая рамка для домашних животных + Поле объемного звука, И остаток уже не равен со всех четырех сторон (Верхнее поле увеличивается в соответствии с максимальной высотой пузырька.), Значит нельзя нажать
 * «Ширина окна/4»Реверс, В противном случае общее смещение области попадания. Слева 2/Верхнее смещение определяется стороной рендеринга setBounds Отчет 2, Правая часть нажимается основным процессом
 * «Ширина окна − Ширина корпуса − Смещение влево»Рассчитать 2——После того, как система снова прикрепит окно к рабочему пространству, тело переместится вправо в окне., Левое и правое число больше не совпадают.. 
 *
 * @param bounds - прямоугольник окна (DIP). 
 * @param margins - Левое значение, сообщенное стороной рендеринга/верхнее смещение (DIP), Правую часть можно найти по адресу margins.r дает. 
 */
function spriteHitRect(bounds, margins) {
  const legacy = Math.round(bounds.width / 4);
  const ml = Number.isFinite(margins?.l) ? margins.l : legacy;
  const mt = Number.isFinite(margins?.t) ? margins.t : legacy;
  const mr = Number.isFinite(margins?.r) ? margins.r : ml;
  const stageW = Math.max(0, bounds.width - ml - mr);
  const stageH = (stageW * CANVAS_H) / STAGE_W;
  const bottomPad = (stageH * (CANVAS_H - FEET_Y)) / CANVAS_H;
  return {
    left: bounds.x + ml + (HIT_BOX.x0 / STAGE_W) * stageW,
    top: bounds.y + mt + bottomPad + (HIT_BOX.y0 / CANVAS_H) * stageH,
    right: bounds.x + ml + (HIT_BOX.x1 / STAGE_W) * stageW,
    bottom: bounds.y + mt + bottomPad + (HIT_BOX.y1 / CANVAS_H) * stageH,
  };
}

/** Определить интервал опроса (ms) */
const POINTER_POLL_MS = 60;

/** Курсор останавливается в области полей окна Максимальное время удержания (Нет 2 busy)Валера 147 (ms): Восстановление проникновения при превышении */
const OFF_BODY_RELEASE_MS = 400;

/**
 * Разделение курсора относительно окна: 'outside' | 'body' | 'margin'. 
 *
 * Помимо оценки, основной процесс также определяет продолжительность пребывания в области накопленной маржи в соответствии с разделом.; Правила разделов сохраняются только здесь, Избегайте смещения двух каналов. 
 *
 * @param bounds - прямоугольник окна (DIP). 
 * @param point - Истинная позиция курсора (DIP). 
 * @param margins - Левое значение, сообщенное стороной рендеринга/верхнее смещение (DIP), См. spriteHitRect. 
 * @returns раздел 2. 
 */
function pointerZone(bounds, point, margins) {
  const inWindow =
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y < bounds.y + bounds.height;
  if (!inWindow) return 'outside';
  const r = spriteHitRect(bounds, margins);
  const inSprite = point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
  return inSprite ? 'body' : 'margin';
}

/**
 * Должно ли окно оставаться прозрачным- Первый параметр (setIgnoreMouseEvents Валера 148). 
 * busy Местоположение вообще не участвует в течение периода: Питомец отстает от курсора при перетаскивании, Определение положения прервет текущий pointermove/pointerup. 
 *
 * @param ignoring - Является ли текущее проникновение (Возьмите основной образ процесса, Не допускайте потери синхронизации при проходе на стороне рендеринга.). 
 * @param busy - Использует ли сторона рендеринга ввод с помощью мыши в этом окне. 
 * @param offBodyMs - Область поля Продолжительность непрерывного пребывания (Нет 2 busy)Валера 149. 
 * @param input - Прямоугольник управления и метка перетаскивания, сообщаемые стороной рендеринга. 
 * @param margins - Левое значение, сообщенное стороной рендеринга/верхнее смещение (DIP). 
 * @returns Новый статус проникновения. 
 */
function decideWindowIgnore(bounds, point, ignoring, busy, offBodyMs = 0, input, margins) {
  if (busy) {
    if (!input || input.dragging) return false; // Совместимость со старыми терминалами рендеринга.; Перетаскивание никогда не прерывается определением позиции.
    const inControl = input.rects.some(
      (r) =>
        point.x >= bounds.x + r.x &&
        point.x < bounds.x + r.x + r.width &&
        point.y >= bounds.y + r.y &&
        point.y < bounds.y + r.y + r.height,
    );
    return !inControl && pointerZone(bounds, point, margins) !== 'body';
  }
  const zone = pointerZone(bounds, point, margins);
  if (zone === 'outside') return true; // За окном: Восстановить проникновение
  if (zone === 'body') return false; // О домашних животных: Интерактивный
  if (offBodyMs >= OFF_BODY_RELEASE_MS) return true; // Тайм-аут оставшейся области: Восстановить проникновение
  return ignoring; // Область поля Продолжительность непрерывного пребывания: держи (Меню/Всплывающее окно от busy переопределить 2)
}

/**
 * Это кадр-«Только что покинул тело»: Соответственно, основной процесс уведомляет окончание рендеринга о необходимости закрытия плавающего приглашения.. 
 *
 * Запрос только на стороне рендеринга mousemove Свернуть 3, И питомец уходит сам по себе, или когда окно подхватывается другим окном. mousemove, 
 * Свернуть можно дополнить только опросом курсора, не зависящим от событий.. 
 *
 * @param prevZone - Раздел предыдущего кадра; Если первая доля не имеет предыдущей доли, это undefined. 
 * @param zone - Раздел этого бита. 
 * @returns Валера 120 body → Нет 2 body для Возвращается, когда true. 
 */
function leavesBody(prevZone, zone) {
  return prevZone === 'body' && zone !== 'body';
}

/**
 * Рассчитать 4 Linux/XWayland локальное окно X11 ShapeInput Список прямоугольников физических пикселей (и spriteHitRect Гомология). 
 * Перетащите или отпустите в состоянии занятости без прямоугольных деталей, чтобы предотвратить освобождение всего окна.; Обычная обрезка«Хит-бокс онтологии + Текущий прямоугольник управления». 
 */
function computeLinuxInputRects(bounds, { margins, input, scale: displayScale = 1, busy = false } = {}) {
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return [];
  const scale = Number.isFinite(displayScale) && displayScale > 0 ? displayScale : 1;
  const winW = Math.max(0, Math.round(bounds.width * scale));
  const winH = Math.max(0, Math.round(bounds.height * scale));
  if (winW <= 0 || winH <= 0) return [];
  if (busy && (!input || input.dragging === true)) return [{ x: 0, y: 0, width: winW, height: winH }];
  const toPhysRect = (left, top, right, bottom) => {
    const x0 = Math.max(0, Math.min(winW, Math.floor(left * scale)));
    const y0 = Math.max(0, Math.min(winH, Math.floor(top * scale)));
    const x1 = Math.max(x0, Math.min(winW, Math.ceil(right * scale)));
    const y1 = Math.max(y0, Math.min(winH, Math.ceil(bottom * scale)));
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
  };
  const rects = [];
  const hit = spriteHitRect({ x: 0, y: 0, width: bounds.width, height: bounds.height }, margins);
  const bodyRect = toPhysRect(hit.left, hit.top, hit.right, hit.bottom);
  if (bodyRect) rects.push(bodyRect);
  // Расстояние между столбцами родительского и дочернего меню в каскадном меню PANEL_GAP=4, Расширение управления 6 DIP Соединение соседних столбцов в подключенный домен, Срабатывание противоскольжения при пересечении зазоров. LeaveNotify Меню закрыто по ошибке
  const pad = 6;
  for (const r of input?.rects || []) {
    if (!r || !(r.width > 0) || !(r.height > 0)) continue;
    const item = toPhysRect(r.x - pad, r.y - pad, r.x + r.width + pad, r.y + r.height + pad);
    if (item) rects.push(item);
  }
  return rects;
}

module.exports = {
  HIT_BOX,
  CANVAS_H,
  STAGE_W,
  FEET_Y,
  POINTER_POLL_MS,
  OFF_BODY_RELEASE_MS,
  spriteHitRect,
  pointerZone,
  decideWindowIgnore,
  leavesBody,
  computeLinuxInputRects,
};
