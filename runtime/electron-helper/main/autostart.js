'use strict';
/**
 * Linux Автоматический запуск при загрузке: в XDG autostart Ведение каталога Семантическое выравнивание записей для .desktop запись. 
 *
 * и Windows/macOS Валера 128: Система (Файл)— единственный истинный источник, Читай сейчас, когда читаешь, Не сохранять конфигурацию как; 
 * Сбой переключения требует от вызывающего абонента считывания статуса, Не притворяйтесь, что действуете. 
 * Записывать только каталог пользователя ($XDG_CONFIG_HOME или ~/.config), Не трогайте системные каталоги, В соответствии с позиционированием зеленой версии. 
 * @module dsh-pet/runtime/electron-helper/main/autostart
 */

const { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { dirname, join } = require('node:path');

/** Исправлено имя файла для автозапускающихся записей.; Нажмите на него, чтобы удалить как закрытие, так и удаление..  */
const ENTRY_NAME = 'dsh-pet.desktop';

/**
 * Каталог, в котором находится автозапускающаяся запись.. 
 *
 * @param env - Переменные среды, Среда процесса по умолчанию (Тестовая инъекция). 
 * @param home - Домашний каталог пользователя, По умолчанию `os.homedir()` (Тестовая инъекция). 
 * @returns абсолютный путь. 
 */
function autostartDir(env = process.env, home = homedir()) {
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'autostart');
}

/** Абсолютный путь к файлу записи запуска.  */
function autostartPath(env = process.env, home = homedir()) {
  return join(autostartDir(env, home), ENTRY_NAME);
}

/**
 * Программа, которая будет выполняться в записи: Упакованные приложения предпочтительно используют сценарии запуска в одном и том же каталоге.. 
 *
 * Скрипт отвечает за откат, когда песочницу невозможно запустить. `--no-sandbox`, , чем прямо ссылаясь на Electron Основная программа работает стабильно; 
 * Нет сценария (Пакеты разработки или другие платформы)возвращает сам исполняемый файл. 
 */
function autostartExec(execPath = process.execPath) {
  if (execPath.endsWith('.sh')) return execPath;
  const launcher = join(dirname(execPath), 'dsh-pet.sh');
  return existsSync(launcher) ? launcher : execPath;
}

/** Создать полное содержимое записи (Оставьте новую строку в конце, Облегчает ручное изменение).  */
function desktopEntry(execPath = process.execPath) {
  return (
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=dsh-pet',
      'Comment=DSH Домашние животные на рабочем столе (Автоматический запуск при загрузке)',
      `Exec=${autostartExec(execPath)}`,
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      'Hidden=false',
    ].join('\n') + '\n'
  );
}

/**
 * Прочитайте, включена ли она в данный момент. 
 *
 * Недостаточно существования файла: `Exec` Указанная цель также должна оставаться там.. Каталог перемещается и читается как«Выкл.», 
 * Если пользователь перепроверит его, он будет перезаписан в соответствии с новым путем., не оставит запись об ошибке запуска.. 
 *
 * @returns включен и цель достижима. true; Любой сбой чтения рассматривается как закрытие. 
 */
function isEnabled(options = {}) {
  const { env = process.env, home = homedir() } = options;
  try {
    const file = autostartPath(env, home);
    if (!existsSync(file)) return false;
    const line = readFileSync(file, 'utf8')
      .split('\n')
      .find((text) => text.startsWith('Exec='));
    if (!line) return false;
    const target = line.slice('Exec='.length).trim();
    return target !== '' && existsSync(target);
  } catch {
    return false;
  }
}

/**
 * Коммутатор запускается автоматически: Если этот параметр включен, сначала запишите временный файл, а затем переименуйте его., Не оставляйте половину записей.. 
 *
 * @param on - true Введите запись, false Удалить запись. 
 * @throws Выдается при сбое записи на диск., Вызывающий абонент сам решает, как подсказать (и Windows Сторона согласована: Не проглатывайте ошибки). 
 */
function setEnabled(on, options = {}) {
  const { env = process.env, home = homedir(), execPath = process.execPath } = options;
  const file = autostartPath(env, home);
  if (!on) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.tmp';
  writeFileSync(temp, desktopEntry(execPath), 'utf8');
  renameSync(temp, file);
}

module.exports = { ENTRY_NAME, autostartDir, autostartExec, autostartPath, desktopEntry, isEnabled, setEnabled };
