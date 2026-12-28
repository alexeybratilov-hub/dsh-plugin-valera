'use strict';
/**
 * Самопроверка дыма: DSH_PET_SMOKE=1 Окно проверки задержки, Рендеринг 2, Анимация и интерактивные ссылки, Выход после создания скриншота. 
 *
 * Вводится только во время разработки и устранения неполадок.; Этот элемент проверки требует чтения таблицы окон и сквозного зеркалирования на стороне основного процесса., Итак, передано вызывающим абонентом, Не сохранять статус. 
 * @module dsh-pet/runtime/electron-helper/main-smoke
 */

const path = require('node:path');
const { writeFileSync } = require('node:fs');

/**
 * Запустите дымовую проверку. 
 * @param deps.app - Electron app (Выход и временный каталог). 
 * @param deps.windows - Столик у окна для домашних животных. 
 * @param deps.windowIgnore - Проникло ли в настоящее время каждое окно (Главный образ процесса). 
 * @param deps.setPointerFallbackPaused - Приостановить нижний опрос во время проверки проникновения туда и обратно.. 
 */
function runSmokeCheck({ app, windows, windowIgnore, setPointerFallbackPaused }) {
  const smokeOut = process.env.DSH_PET_SMOKE_OUT || path.join(app.getPath('temp'), 'dsh-pet-smoke.png');
  const afterMs = Number(process.env.DSH_PET_SMOKE_AFTER_MS || 9000);
  const target = windows.values().next().value;
  if (target) {
    // Окончание упреждающего рендеринга console (Анимация позиционирования/Баланс/Проблема с ошибкой)
    target.webContents.on('console-message', (event) => {
      console.log(`[renderer:${event.level}] ${event.message}`);
    });
  }
  setTimeout(async () => {
    try {
      const first = windows.values().next().value;
      if (first && !first.isDestroyed()) {
        const dump = await first.webContents.executeJavaScript(`(async () => ({
          hasBridge: typeof window.petBridge !== 'undefined',
          hasSetInteractive: typeof window.petBridge?.setInteractive === 'function',
          viewport: window.innerWidth + 'x' + window.innerHeight,
          dpr: window.devicePixelRatio,
          debug: window.__dshPetDebug || null,
          sprites: document.querySelectorAll('.pet-sprite').length,
          errorVisible: document.getElementById('pet-error').classList.contains('visible'),
          errorText: document.getElementById('pet-error').textContent,
          firstBubble: (document.querySelector('.pet-bubble.is-on') || { textContent: '' }).textContent.slice(0, 120),
          hitCursor: (function () {
            var hit = document.querySelector('.pet-hit');
            return hit ? getComputedStyle(hit).cursor : '';
          })(),
          dragTransform: (function () {
            var hit = document.querySelector('.pet-hit');
            var stage = document.querySelector('.pet-stage');
            if (!hit || !stage) return 'no-sprite';
            var out = { idle: stage.style.transform };
            hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 120, screenX: 120, screenY: 120, pointerId: 91 }));
            out.duringClick = stage.style.transform;
            hit.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 120, clientY: 120, screenX: 120, screenY: 120, pointerId: 91 }));
            out.afterClick = stage.style.transform;
            hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200, screenX: 200, screenY: 200, pointerId: 92 }));
            hit.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 280, clientY: 240, screenX: 280, screenY: 240, pointerId: 92 }));
            out.duringDrag = stage.style.transform;
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 280, clientY: 240, screenX: 280, screenY: 240, pointerId: 92 }));
            out.afterDrag = stage.style.transform;
            return out;
          })(),
          releaseKeptPosition: await (async function () {
            // Независимый инвариант: Сначала перетащите питомца в фиксированную безопасную точку в рабочей области. (600,300), После отпускания положение окна должно оставаться на месте.. 
            // Физика перетаскивания (Пружинный последователь+выбросить)Далее 2: После прыжка в длину с указателем требуется пружина. ~0.3s Конвергенция, 
            // Оставайтесь дольше, чем RELEASE_STALE_MS(150ms) Решение как«Осторожно отпусти» (Оценить скорость null, Никаких бросков)——
            // Так что сначала подождите, пока пружина встанет на место., Не отпускай, пока не останешься подольше, Только тест"Есть ли какие-либо смещения на момент релиза-". 
            var d = window.__dshPetDebug;
            var hit = document.querySelector('.pet-hit');
            if (!d || !d.dragPos || !hit) return null;
            var P = { x: d.dragPos.x, y: d.dragPos.y };
            var T = { x: 600, y: 300 }; // Верхний левый угол целевого окна (1708×1020 В рабочей зоне, Держитесь подальше со всех сторон)
            var upX = 1000 + (T.x - P.x);
            var upY = 600 + (T.y - P.y);
            var sleep = function (ms) {
              return new Promise(function (r) {
                setTimeout(r, ms);
              });
            };
            hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 1000, clientY: 600, screenX: 1000, screenY: 600, pointerId: 93 }));
            hit.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: upX, clientY: upY, screenX: upX, screenY: upY, pointerId: 93 }));
            await sleep(400); // Весна следует за сближением
            var during = { x: d.dragPos.x, y: d.dragPos.y };
            await sleep(200); // Срок действия трека истек → Оценить скорость null → Осторожно отпусти (Никаких бросков)
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: upX, clientY: upY, screenX: upX, screenY: upY, pointerId: 93 }));
            await sleep(80); // Обработка релиза завершена
            var released = d.lastDragRelease ? { x: d.lastDragRelease.x, y: d.lastDragRelease.y } : null;
            return {
              during: during,
              released: released,
              kept: !!(released && Math.abs(released.x - during.x) <= 1 && Math.abs(released.y - during.y) <= 1),
            };
          })(),
          interactiveFlip: (function () {
            // Определение попадания при проникновении щелчка: Курсор находится в области попадания.→Интерактивный; Удалить 7→Проникновение; Перетаскивание (pointer Захвачено)→Принудительная интерактивность. 
            // hitRect Да 3 sprite координаты, mousemove Использовать координаты окна——Тестовое событие должно добавить смещение тела внутри окна. winOffset. 
            var d = window.__dshPetDebug;
            var hit = document.querySelector('.pet-hit');
            if (!d || !d.hitRect || !d.winOffset || !hit) return null;
            var r = d.hitRect;
            var m = d.winOffset;
            var xIn = m.x + r.x + r.w / 2;
            var yIn = m.y + r.y + r.h / 2;
            var xOut = Math.max(0, m.x + r.x - 20);
            var yOut = Math.max(0, m.y + r.y - 20);
            var out = {};
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: xIn, clientY: yIn, screenX: xIn, screenY: yIn }));
            out.inside = d.interactive === true;
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut }));
            out.outside = d.interactive === false;
            hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: xIn, clientY: yIn, screenX: xIn, screenY: yIn, pointerId: 94 }));
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut }));
            out.duringDragForced = d.interactive === true;
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: xOut, clientY: yOut, screenX: xOut, screenY: yOut, pointerId: 94 }));
            return out;
          })(),
          videoSrcA: (document.querySelectorAll('.pet-sprite video')[0] || { src: '' }).src,
          videoSrcB: (document.querySelectorAll('.pet-sprite video')[1] || { src: '' }).src,
          // Самотестирование контекстного меню: Распространяется в зоне попадания contextmenu → Проверьте монтирование меню/корневая копия/Подпанель/Ошибка выполнения
          menuSmoke: await (async function () {
            // спереди drag/release/interactive Тест просто утащил питомца: justDragged 100ms Щелкните правой кнопкой мыши на внутреннем щите., 
            // Реальные пользователи не будут щелкать правой кнопкой мыши сразу после перетаскивания.——Сначала подожди 250ms Устраните это влияние времени
            await new Promise(function (resolve) {
              setTimeout(resolve, 250);
            });
            var hit = document.querySelector('.pet-hit');
            var d = window.__dshPetDebug;
            if (!hit || !d) return null;
            var errsBefore = (d.errors || []).length;
            try {
              hit.dispatchEvent(
                new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 400, clientY: 260, screenX: 400, screenY: 260 }),
              );
            } catch (err) {
              return { threw: String(err), menuMounted: false };
            }
            var menu = document.querySelector('.dsh-pet-menu');
            var out = {
              threw: null,
              menuMounted: !!menu,
              menuOpen: d.menuOpen === true,
              rootText: menu ? menu.textContent.slice(0, 60) : '',
              errsNew: (d.errors || []).length - errsBefore,
            };
            if (menu) {
              var branch = menu.querySelector('.dsh-pet-menu-branch');
              if (branch) {
                branch.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: menu }));
                var panels = Array.prototype.slice.call(
                  menu.querySelectorAll('.dsh-pet-menu-column'),
                );
                var visible = function () {
                  return panels.filter(function (p) {
                    return p.style.display !== 'none';
                  });
                };
                out.panelCount = panels.length;
                out.lvl2AfterHoverRoot = visible().length;
                // Уровень 2 Первая категория под: наведите курсор«Действие»Валера 136 → Открыть панель третьего уровня (Специальная анимация)
                var panel1 = visible().filter(function (p) {
                  return p !== panels[0];
                })[0];
                if (panel1) {
                  var cat = panel1.querySelector('.dsh-pet-menu-branch');
                  if (cat) {
                    cat.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: panel1 }));
                    await new Promise(function (resolve) {
                      setTimeout(resolve, 50);
                    });
                    out.lvl3AfterHoverCat = visible().length;
                    // Воспроизвести путь пользователя: Переместите указатель мыши из элемента категории на панель третьего уровня. (Сначала выйдите из элемента категории и введите 4px пробел, 
                    // Снова войдите в панель третьего уровня.)——В проломе mouseleave Организуем 160ms Таймер закрытия
                    cat.dispatchEvent(
                      new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }),
                    );
                    await new Promise(function (resolve) {
                      setTimeout(resolve, 60);
                    });
                    var panel2 = visible()[visible().length - 1];
                    if (panel2) {
                      panel2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                    }
                    await new Promise(function (resolve) {
                      setTimeout(resolve, 220);
                    });
                    out.lvl3SurvivedAfterReenter = visible().length;
                    // Крайние случаи: Промежуток остается дольше, чем задержка закрытия (Мышь колеблется)
                    cat.dispatchEvent(
                      new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }),
                    );
                    await new Promise(function (resolve) {
                      setTimeout(resolve, 260);
                    });
                    out.lvl3AfterGapHover = visible().length;
                  }
                }
              }
            }
            return out;
          })(),
        }))()`);
        console.log(
          '[dsh-pet-desktop-helper] smoke dump: windows=' +
            windows.size +
            ' ids=' +
            JSON.stringify([...windows.keys()]) +
            ' => ' +
            JSON.stringify(dump),
        );
        console.log('[dsh-pet-desktop-helper] smoke bounds:', JSON.stringify(first.getContentBounds()));
        // Нажмите, чтобы проникнуть round-trip: true → Ввод захвата окна, false → Восстановить полное проникновение окна; Статус берётся из основного образа процесса Приостановить опрос во время. 
        // Валера 137: Переворачивается по реальному курсору, Если мышь не находится на питомце, когда есть дым, статус этого утверждения будет перезаписан.. 
        setPointerFallbackPaused(true);
        await first.webContents.executeJavaScript('window.petBridge.setInteractive(true); true;');
        await new Promise((r) => setTimeout(r, 80));
        const interactiveIgnoring = windowIgnore.get(first.id);
        await first.webContents.executeJavaScript('window.petBridge.setInteractive(false); true;');
        await new Promise((r) => setTimeout(r, 80));
        const passthroughIgnoring = windowIgnore.get(first.id);
        setPointerFallbackPaused(false);
        console.log(
          '[dsh-pet-desktop-helper] smoke interactive round-trip:',
          JSON.stringify({ interactiveIgnoring, passthroughIgnoring }),
        );
        const image = await first.webContents.capturePage();
        writeFileSync(smokeOut, image.toPNG());
        console.log('[dsh-pet-desktop-helper] smoke capture:', smokeOut);
      }
    } catch (error) {
      console.error('[dsh-pet-desktop-helper] smoke capture failed:', error);
    }
    setTimeout(() => app.quit(), 500);
  }, afterMs);
}

module.exports = { runSmokeCheck };
