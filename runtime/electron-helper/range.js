/**
 * Один сегмент Материальный ответ HTTP Range Анализ: Дай bridge Валера 150. 
 *
 * со стороны хоста src/host/http.ts Валера parseRange Та же семантика 2; Рабочая среда и границы сборки с обеих сторон различны (Node http и Electron
 * protocol.handle), Каждый реализует один. 
 * @module dsh-pet/runtime/electron-helper/range
 */
'use strict';

/**
 * Анализ одного сегмента Range Голова. 
 *
 * только принять `bytes=<start>-<end>`, `bytes=<start>-`, `bytes=-<suffix>` Три формы с одним сегментом; Несколько абзацев, Единица измерения не соответствует, 
 * Недопустимый возврат синтаксиса null (Вернуться к полной копии), Начальная точка находится за пределами границ или start > end Возврат 'unsatisfiable' (Ответить 416). 
 * @param header - Исходное значение заголовка запроса, может быть 2 null. 
 * @param totalBytes - Общее количество байт в файле; Игнорировать неположительные числа. Range. 
 * @returns Закрытый интервал `{ start, end }`, 'unsatisfiable' или null. 
 */
function parseRange(header, totalBytes) {
  if (!header || totalBytes <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match) return null;
  const startText = match[1];
  const endText = match[2];
  if (startText === '' && endText === '') return null;

  if (startText === '') {
    // форма суффикса: bytes=-N, Бери конец N Байт
    const suffixLength = Number(endText);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    return { start: Math.max(0, totalBytes - suffixLength), end: totalBytes - 1 };
  }

  const start = Number(startText);
  const end = endText === '' ? totalBytes - 1 : Number(endText);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= totalBytes) return 'unsatisfiable';
  return { start, end: Math.min(end, totalBytes - 1) };
}

module.exports = { parseRange };
