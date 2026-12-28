/**
 * Различия платформ для поддонов (Чистое суждение, Нет 3 require electron). 
 *
 * Правила живут здесь, main.js Только проводное соединение, должно быть 3 node:test Прямая загрузка: macOS Строка меню имеет темные и светлые цвета. Значок, должен быть нажат
 * Обработка изображений шаблона и всплывающее меню при щелчке левой кнопкой мыши; Windows Валера setContextMenu Берет на себя только щелчок правой кнопкой мыши, Значок также будет включен в дополнительную панель.; 
 * Linux Валера click Событие недостоверно, родной GNOME Значок в трее не отображается по умолчанию.. Этими разностными кодами невозможно управлять., Распространяется только по платформам.. 
 * @module dsh-pet/runtime/electron-helper/tray-platform
 */
'use strict';

/**
 * Переключатель платформы для поддона. 
 *
 * @param platform - process.platform Валера 169. 
 * @returns templateImage Обрабатывается ли значок в соответствии с изображением шаблона; leftClickPopsMenu Нужно ли вручную открывать меню при щелчке левой кнопкой мыши; 
 *   hideDock Скрывать ли Dock Валера 63 (macOS Собственный). 
 */
function trayPlatform(platform) {
  const mac = platform === 'darwin';
  return {
    templateImage: mac,
    leftClickPopsMenu: platform === 'win32',
    hideDock: mac,
  };
}

module.exports = { trayPlatform };
