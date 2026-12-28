'use strict';
/**
 * userData Решение Директории: Возврат в состояние, когда исходный каталог недоступен для записи. $DSH_HOME Под собственным profile. 
 *
 * Учитываются только пути и возможность записи., Не трогай Electron; Возможность записи должна быть проверена путем фактической записи файла.——
 * Windows вкл. fs.access Отражает только свойства, доступные только для чтения., Без проверки ACL, Ложное срабатывание при ограниченных токенах. 
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Имя временного файла для определения возможности записи; Удалить сразу после написания.  */
const PROBE_NAME = '.dsh-pet-write-probe';

/**
 * DSH Домашний каталог: DSH_HOME Приоритет, Не настроен возврат к ~/.dsh (с хостом dshHomeDir Тот же калибр). 
 *
 * @param {NodeJS.ProcessEnv} [env] - Переменные среды, По умолчанию 3 process.env. 
 * @param {string} [home] - Домашний каталог пользователя, По умолчанию 3 os.homedir(). 
 * @returns {string} абсолютный путь. 
 */
function dshHomeDir(env = process.env, home = os.homedir()) {
  return env.DSH_HOME || path.join(home, '.dsh');
}

/**
 * Попробуйте сделать каталог доступным для записи.: Создать каталог, Файл обнаружения записи, Удалить еще раз. 
 *
 * @param {string} dir - Целевой каталог. 
 * @param {object} fileSystem - fs Совместимые объекты. 
 * @returns {{ ok: boolean, error: Error | null }} Ошибка с исходной ошибкой. 
 */
function tryPrepareDir(dir, fileSystem) {
  try {
    fileSystem.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, PROBE_NAME);
    fileSystem.writeFileSync(probe, '');
    fileSystem.unlinkSync(probe);
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Действительно ли каталог доступен для записи-. 
 *
 * @param {string} dir - Целевой каталог. 
 * @param {object} [deps] - `{ fs }`: Тест введен fs Совместимые объекты. 
 * @returns {boolean} Все три шага должны быть успешными. true. 
 */
function isWritableDir(dir, deps = {}) {
  return tryPrepareDir(dir, deps.fs || fs).ok;
}

/**
 * Решение helper Окончательное использование userData Оглавление: Если исходный каталог доступен для записи, используйте исходный каталог., В противном случае используйте каталог DSH Валера 139 profile. 
 *
 * @param {object} input - Ввод решения Текущее значение. 
 * @param {string} input.currentDir - app.getPath('userData') Валера 140. 
 * @param {string} input.dshHome - DSH Домашний каталог (См. {@link dshHomeDir}). 
 * @param {boolean} input.appMode - Следует ли применять режим независимо; и DSH helper отдельный profile, Не пинайте друг друга. 
 * @param {object} [input.fs] - Тест введен fs Совместимые объекты. 
 * @returns {{ dir: string, fallback: boolean, error: Error | null }} Конечный каталог, Откатить ли, Причина сбоя отката. 
 */
function resolveUserDataDir(input) {
  const fileSystem = input.fs || fs;
  const primary = tryPrepareDir(input.currentDir, fileSystem);
  if (primary.ok) return { dir: input.currentDir, fallback: false, error: null };
  const fallbackDir = path.join(input.dshHome, 'dsh-pet', input.appMode ? 'app-profile' : 'electron-profile');
  const fallback = tryPrepareDir(fallbackDir, fileSystem);
  if (fallback.ok) return { dir: fallbackDir, fallback: true, error: null };
  return { dir: input.currentDir, fallback: false, error: fallback.error };
}

module.exports = { dshHomeDir, isWritableDir, resolveUserDataDir };
