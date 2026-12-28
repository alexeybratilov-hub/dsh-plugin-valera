/** Разбиение текста облачка: не более MAX_BUBBLE_CHARS знаков (Unicode code points) на облачко. */
export const MAX_BUBBLE_CHARS = 100;

/**
 * Разбивает текст на последовательные облачка не длиннее max знаков.
 * Старается резать по концу предложения, затем по ; : , затем по пробелу.
 * Длинное слово без пробелов режется жёстко по code points.
 */
export function splitBubbleText(input, max = MAX_BUBBLE_CHARS) {
  const limit = Math.max(1, Math.floor(Number(max) || MAX_BUBBLE_CHARS));
  const norm = String(input ?? '').replace(/\r\n?/g, '\n').replace(/[\t ]+/g, ' ').replace(/\s*\n+\s*/g, ' ').trim();
  if (!norm) return [];
  let rest = Array.from(norm);
  const chunks = [];
  const boundaryAt = (arr, limit, kinds) => {
    const upto = Math.min(limit, arr.length);
    for (const kind of kinds) {
      const minJ = Math.max(1, Math.floor(limit * (kind === 'sentence' ? 0.25 : 0.35)));
      for (let j = upto; j >= minJ; j -= 1) {
        const prev = arr[j - 1];
        const next = arr[j];
        const atBoundary = next === undefined || /\s/.test(next);
        if (!atBoundary) continue;
        if (kind === 'sentence' && /[.!?…]/.test(prev)) return j;
        if (kind === 'clause' && /[;:,]/.test(prev)) return j;
        if (kind === 'space' && /\s/.test(prev)) return j;
      }
    }
    return -1;
  };
  while (rest.length > limit) {
    let cut = boundaryAt(rest, limit, ['sentence']);
    if (cut < 0) cut = boundaryAt(rest, limit, ['clause']);
    if (cut < 0) {
      // ищем последний пробел не ниже 25% лимита
      for (let j = limit; j >= Math.max(1, Math.floor(limit * 0.25)); j -= 1) {
        if (/\s/.test(rest[j])) { cut = j; break; }
      }
    }
    if (cut <= 0) cut = limit;
    let chunk = rest.slice(0, cut);
    rest = rest.slice(cut);
    while (chunk.length && /\s/.test(chunk[0])) chunk.shift();
    while (chunk.length && /\s/.test(chunk[chunk.length - 1])) chunk.pop();
    while (rest.length && /\s/.test(rest[0])) rest.shift();
    if (!chunk.length) { chunk = rest.slice(0, limit); rest = rest.slice(limit); }
    const text = chunk.join('').trim();
    if (text) chunks.push(text);
  }
  const tail = rest.join('').trim();
  if (tail) chunks.push(tail);
  return chunks;
}

/** Достаточная длительность показа последовательности облачков (не частота реплик). */
export function bubbleSequenceMs(chunks) {
  const list = Array.isArray(chunks) ? chunks : [String(chunks ?? '')];
  let total = 0;
  for (const chunk of list) {
    const n = Array.from(String(chunk ?? '')).length;
    if (n === 0) continue;
    total += Math.max(2600, Math.min(6500, 1400 + n * 52));
  }
  return total + (list.length > 1 ? 500 : 0);
}

/** Нормализация/валидация готового массива облачков от хоста. */
export function sanitizeBubbleChunks(value, fallbackText, max = MAX_BUBBLE_CHARS) {
  if (Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === 'string' && x.trim() !== '' && Array.from(x).length <= max)) return value.map((x) => x.trim());
  return splitBubbleText(fallbackText ?? '', max);
}
