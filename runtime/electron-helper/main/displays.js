'use strict';
/**
 * Горячее обновление монитора и калибровка масштабирования главного экрана: Разрешение, Масштаб, Подключение и поворот сделают недействительной геометрию рабочего стола., Пересчитать здесь и отправить во все окна. 
 *
 * События будут происходить постоянно, Перерасчет только один раз после устранения дребезга. Когда действует линеаризация screen API Сообщается только принудительное значение, Необходимо перезапустить реальное масштабирование главного экрана.
 * Вопрос процесса; Когда кеш содержит старые значения, окно будет построено с неправильным кратным., Так что проведите самопроверку после сборки окна., Если противоречиво, исправьте и перестройте окно.. 
 * @module dsh-pet/runtime/electron-helper/main/displays
 */

/** Сколько времени занимает самопроверка масштабирования главного экрана после создания окна- (миллисекунды): Оставьте первый кадр и начнется анимация., Само асинхронное обнаружение требует 0.3–0.6 секунд */
const SCALE_VERIFY_DELAY_MS = 1500;
/** Сколько времени занимает самопроверка после инцидента с монитором- (миллисекунды): За одно изменение может произойти несколько событий, Спросите еще раз, когда топология станет стабильной. */
const SCALE_VERIFY_EVENT_DELAY_MS = 1000;

/**
 * Подпишитесь, чтобы видеть изменения и нажимать. 
 *
 * @param deps.screen - Electron screen. 
 * @param deps.petWindows - Возможности окна (Геометрия, Таблица окон, Панель задач). 
 * @param deps.dpi - DPI Способность (forcedScale / primaryScale / probePrimaryScaleAsync / setPrimaryScale). 
 * @returns Немедленно пересчитать, Три входа для предотвращения дребезга пересчета и масштабирования самопроверки. 
 */
function createDisplaySync({ screen, petWindows, dpi }) {
  /** Самопроверка, работает ли он: Когда в период обнаружения происходит другое событие, дочерний процесс больше не будет перекрываться. */
  let scaleVerifyInFlight = false;

  /**
   * Корректура масштабирования главного экрана: Записать обратно в кеш, если оно не соответствует значению в памяти., Обновление множителя и перестроение окна. 
   *
   * Даже если запись в кэш не удалась, он будет перестроен как обычно.——Размеры этого сеанса должны быть правильными, Просто старое значение все равно будет прочитано при следующем холодном старте.. 
   */
  const verifyPrimaryScale = () => {
    if (scaleVerifyInFlight || !(dpi.forcedScale > 0)) return;
    scaleVerifyInFlight = true;
    void dpi.probePrimaryScaleAsync().then((real) => {
      scaleVerifyInFlight = false;
      if (!(real > 0) || Math.abs(real - dpi.primaryScale) <= 1e-6) return;
      const previous = dpi.primaryScale;
      const written = dpi.writeCachedPrimaryScale(real);
      dpi.setPrimaryScale(real);
      petWindows.closeAll();
      petWindows.create();
      console.error(
        '[dsh-pet-desktop-helper] primary scaleFactor ' +
          previous +
          ' -> ' +
          real +
          '; rebuilt windows' +
          (written ? '' : ' (Ошибка записи в кэш, При следующем запуске проверю ещё раз.)'),
      );
    });
  };

  // Горячее обновление монитора: Разрешение/Изменение масштаба, Экран плагина, Поворот сделает недействительной геометрию рабочего стола. (Первоначально использовалось только при создании окон. query инъекция
  // один раз 2, Никогда не обновлять во время выполнения). Пересчитать здесь и отправить во все окна, Рендеринг боковых изменений на месте. 
  let displaysTimer = null;
  const pushDisplays = () => {
    const geo = petWindows.geometry();
    petWindows.state.lastRequestedBounds.clear(); // Изменилась система координат., Кэш дедупликации признан недействительным, Следующий кадр должен быть сброшен один раз
    for (const win of petWindows.state.windows.values()) {
      if (win.isDestroyed()) continue;
      // Изменения топологии монитора также дают возможность реконструкции кнопок панели задач.
      petWindows.keepOffTaskbar(win);
      win.webContents.send('pet:displays', geo);
    }
    console.error('[dsh-pet-desktop-helper] displays changed: ' + JSON.stringify(geo));
    // Возможно, изменился масштаб главного экрана.: Отправьте его на ту же самопроверку, Перестройте окно, если оно несовместимо.
    setTimeout(verifyPrimaryScale, SCALE_VERIFY_EVENT_DELAY_MS).unref?.();
  };
  /** События отображения будут происходить постоянно (Одновременно можно внести несколько изменений), Перерасчет только один раз после устранения дребезга */
  const scheduleDisplays = () => {
    if (displaysTimer) clearTimeout(displaysTimer);
    displaysTimer = setTimeout(() => {
      displaysTimer = null;
      pushDisplays();
    }, 300);
  };
  screen.on('display-metrics-changed', scheduleDisplays);
  screen.on('display-added', scheduleDisplays);
  screen.on('display-removed', scheduleDisplays);

  // В кеше могут находиться старые значения, оставшиеся от последней проверки. (потоковая передача / Удаленный рабочий стол изменен на масштабирование), Если вы это не исправите, вы продолжите строить окна по неправильному кратному.
  setTimeout(verifyPrimaryScale, SCALE_VERIFY_DELAY_MS).unref?.();

  return { push: pushDisplays, schedule: scheduleDisplays, verifyPrimaryScale };
}

module.exports = { createDisplaySync };
