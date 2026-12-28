/**
 * Геометрия рабочего стола: Сменить монитор bounds/workArea Подведите итоги, что необходимо для рендеринга. hull, Поэкранные области и полные панели (Чистый расчет, Не трогай Electron). 
 * macOS Отпустите верхний край рабочей области до верхнего края панели. (Домашние животные могут войти в полосу меню.), но сохраните Dock Исключение одной стороны. 
 * @module dsh-pet/runtime/electron-helper/desktop-geometry
 */
'use strict';

const { HIT_BOX, STAGE_W, CANVAS_H, FEET_Y } = require('./pointer-target.js');

/**
 * Масштабирование вертикальных швов между разными мониторами (Координаты экрана x). 
 *
 * Для платформ, на которых по-прежнему необходимо избегать швов, удалите прозрачный край, обращенный к швам. Автоматическое восстановление границ для. macOS в main.js Закрыть AppKit Валера 124, 
 * Разрешить окнам естественным образом охватывать экраны, Этот геометрический обход больше не нужен. 
 *
 * Учитываются только вертикальные швы: Наиболее распространенное расположение настольных питомцев — левое и правое., А горизонтальное поле является основной причиной расширения окна (Вертикальное поле следует оставить для пузырьков воздуха.). 
 * Два экрана должны быть расположены рядом друг с другом слева и справа. (y Интервалы перекрываются)это просто трещина, Левая и правая границы, расположенные одна над другой, не являются швами.. 
 *
 * @param displays - Список мониторов (В том числе bounds/workArea/id/scaleFactor). 
 * @returns шов x Массив координат (В порядке возрастания); Пустой массив, если нет соседнего экрана с другим масштабированием.. 
 */
function scaleSeamsOf(displays) {
  const seams = new Set();
  for (let i = 0; i < displays.length; i++) {
    for (let j = 0; j < displays.length; j++) {
      if (i === j) continue;
      const a = displays[i];
      const b = displays[j];
      if (!a || !b || !a.bounds || !b.bounds) continue;
      const sa = Number(a.scaleFactor) || 1;
      const sb = Number(b.scaleFactor) || 1;
      if (sa === sb) continue; // То же, что и масштабирование: Окно не переворачивается при пересечении, Не нужно пополнять баланс
      // a слева, b Справа и по краю Правый край: a — это шов
      const abuts = Math.abs(a.bounds.x + a.bounds.width - b.bounds.x) <= 1;
      const vOverlap = a.bounds.y < b.bounds.y + b.bounds.height && b.bounds.y < a.bounds.y + a.bounds.height;
      if (abuts && vOverlap) seams.add(b.bounds.x);
    }
  }
  return [...seams].sort((p, q) => p - q);
}

/**
 * Рассчитать геометрию рабочего стола из списка отображения (Координаты экрана). 
 *
 * @param displays - Список мониторов (В том числе bounds/workArea/id/scaleFactor). 
 * @param primaryId - Главный экран id. 
 * @param platform - process.platform. 
 */
function buildDeskGeometry(displays, primaryId, platform) {
  const workAreas = displays.map((d) => ({ ...d.workArea }));
  const panels = displays.map((d) => ({ ...d.bounds }));
  const areas = workAreas.map((a, i) => {
    if (platform !== 'darwin') return { ...a };
    // Зарезервировано Нижняя часть Dock Валера 125/Двустороннее исключение, Но видимая высота должна достигать верхнего края панели. Автоматическое межэкранное расположение. 
    return { ...a, y: panels[i].y, height: a.y + a.height - panels[i].y };
  });
  const x = Math.min(...areas.map((a) => a.x));
  const y = Math.min(...areas.map((a) => a.y));
  return {
    hull: {
      x,
      y,
      width: Math.max(...areas.map((a) => a.x + a.width)) - x,
      height: Math.max(...areas.map((a) => a.y + a.height)) - y,
    },
    areas,
    workAreas,
    panels,
    primaryIndex: Math.max(
      0,
      displays.findIndex((d) => d.id === primaryId),
    ),
    topInsetRatio: platform === 'darwin' ? (HIT_BOX.y0 + CANVAS_H - FEET_Y) / STAGE_W : 0,
    // macOS было отключено перед созданием окна.; Сохранять полное поле окна при первом кадре и горячей замене. 
    scaleSeams: platform === 'darwin' ? [] : scaleSeamsOf(displays),
  };
}

module.exports = { buildDeskGeometry, scaleSeamsOf };
