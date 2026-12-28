/**
 * Рабочий стол Helper Валера«Если хост ушел, просто отступите сами»Чистое суждение. 
 *
 * Helper Валера stdout/stderr — канал, предоставленный хостом, Хост исчезает, как только выходит из ридера., Получите это в следующий раз, когда будете писать EPIPE; 
 * Ошибки потока, которые не отслеживаются, станут неперехваченными исключениями. Процессор по умолчанию, И Electron отображает только модальные окна, Не выходить. 
 * Здесь выносится только суждение (Нет 3 require electron), Основная часть процесса отвечает за мониторинг, Начать опрос и выйти. 
 * @module dsh-pet/runtime/electron-helper/host-liveness
 */

'use strict';

/** Интервал обнаружения выживаемости хоста (ms): Хост пропал больше всего 2s Конвергенция, Цена указана всего 2s один раз 2 kill(pid, 0) */
const HOST_POLL_MS = 2000;

/**
 * Разбор хоста PID (DSH_PET_HOST_PID, Хост 4 spawn при инъекции). 
 * Незаконно или нет возврата 0, Вызывающий абонент не выполняет соответствующее обнаружение——Я бы предпочел держать настольного питомца в ожидании, пока кто-нибудь его удержит, Не возвращайтесь по ошибке 2. 
 */
function parseHostPid(raw) {
  const pid = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(pid) && pid > 0 ? pid : 0;
}

/**
 * Определен ли хост-процесс исчез-. 
 *
 * `kill(pid, 0)` Проверяется только существование; Только ESRCH Решение 5«Ушёл», EPERM Подождите и относитесь к нему как к живому, 
 * pid Также нелегальные возвраты false: Это решение не должно отступать Произведение. 
 *
 * @param hostPid - Хост 4 PID (parseHostPid Валера 126). 
 * @param kill - Инъекционный, Облегчает одиночное тестирование.. 
 */
function hostIsGone(hostPid, kill = (pid, signal) => process.kill(pid, signal)) {
  if (!(hostPid > 0)) return false;
  try {
    kill(hostPid, 0);
    return false;
  } catch (error) {
    return Boolean(error) && error.code === 'ESRCH';
  }
}

/** Это ошибка потока-«Узел канала пропал.»: EPIPE и ERR_STREAM_DESTROYED Это означает, что хост мертв.  */
function isBrokenPipeError(error) {
  const code = error && error.code;
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED';
}

module.exports = { HOST_POLL_MS, parseHostPid, hostIsGone, isBrokenPipeError };
