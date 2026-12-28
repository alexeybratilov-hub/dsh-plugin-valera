/**
 * Сторожевой таймер панели задач рабочего стола (Чистое суждение, может быть node:test Прямая загрузка). 
 * Windows вкл. `skipTaskbar` Всего один раз 2 `ITaskbarList::DeleteTab`, Не пиши `WS_EX_TOOLWINDOW`: shell Однажды
 * Перестроить панель задач (explorer Сбой при перезапуске, просыпайся, Отображение изменений топологии Кнопка), будет перерегистрирована, А время восстановления не перечислить. 
 * Сторожевой таймер снова выбирает в соответствии с фиксированным ритмом.——`DeleteTab` Идемпотент, Никаких визуальных побочных эффектов., Повторные вызовы не прерывают полноэкранный режим и не отвлекают внимание.. 
 * @module dsh-pet/runtime/electron-helper/taskbar-watchdog
 */

'use strict';

/** Сторожевой пес (ms): shell После восстановления панели задач, Снимайте кнопку не позднее, чем через это время. */
const TASKBAR_WATCHDOG_TICK_MS = 3000;

/** Переключатель по умолчанию для сторожевого таймера; Продюсер- main.js Нажмите DSH_PET_TASKBAR_WATCHDOG Переопределение переменной среды */
const TASKBAR_WATCHDOG_ENABLED = true;

/**
 * Хотите повторить этот кадр- skipTaskbar. 
 *
 * @param platform - process.platform. 
 * @param enabled - Главный выключатель; По умолчанию- TASKBAR_WATCHDOG_ENABLED. 
 * @returns Валера 120 Windows и при включении true. 
 */
function shouldRunTaskbarWatchdog(platform, enabled = TASKBAR_WATCHDOG_ENABLED) {
  return enabled && platform === 'win32';
}

/**
 * Анализ переключателей переменных среды: Только явные `0` / `false` только что закрылось, остается открытым, если он отсутствует или плохо написан. Исходное значение. 
 *
 * @param raw - `DSH_PET_TASKBAR_WATCHDOG` Валера 176. 
 * @returns Включить ли сторожевой таймер. 
 */
function taskbarWatchdogEnabledFromEnv(raw) {
  return raw !== '0' && raw !== 'false';
}

module.exports = {
  TASKBAR_WATCHDOG_ENABLED,
  TASKBAR_WATCHDOG_TICK_MS,
  shouldRunTaskbarWatchdog,
  taskbarWatchdogEnabledFromEnv,
};
