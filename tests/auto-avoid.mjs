// Детерминированные тесты чистой геометрии авто-ухода Валеры (без браузера).
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
const start = source.indexOf('//#valera-auto-avoid-contract-begin');
const end = source.indexOf('//#valera-auto-avoid-contract-end');
if (start < 0 || end < 0) throw new Error('auto-avoid contract block not found in lib/client.js');
const block = source.slice(start, end) + '\nthis.autoAvoid = { autoAvoidIntersects, autoAvoidOverlapArea, autoAvoidBlocked, autoAvoidScore, autoAvoidCandidates, autoAvoidChoose };';
const sandbox = {};
vm.createContext(sandbox);
vm.runInNewContext(block, sandbox, { filename: 'auto-avoid-contract.js' });
const { autoAvoidIntersects, autoAvoidOverlapArea, autoAvoidBlocked, autoAvoidScore, autoAvoidCandidates, autoAvoidChoose } = sandbox.autoAvoid;

const results = [];
function check(name, ok, detail = '') { results.push({ name, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + name + (detail ? ' | ' + detail : '')); }

const now = 100000;
const TTL = 26000;
const occupied = { left: 100, top: 100, right: 250, bottom: 250 };
const activity = [
  { rect: { left: 600, top: 600, right: 700, bottom: 700 }, ts: now - 1000 },
  { rect: occupied, ts: now - 1000 },
  { rect: { left: 0, top: 0, right: 50, bottom: 50 }, ts: now - TTL - 1000 }
];
check('пересечение с новой информацией с зазором', autoAvoidIntersects({ left: 240, top: 100, right: 300, bottom: 200 }, occupied, 20) === true);
check('новая информация далеко — не мешает', autoAvoidBlocked(occupied, [{ rect: { left: 600, top: 600, right: 700, bottom: 700 }, ts: now }], now, TTL, 20) === false);
check('свежая информация под аватаром — блокирует', autoAvoidBlocked(occupied, activity, now, TTL, 20) === true);
check('просроченная активность игнорируется', autoAvoidBlocked(occupied, activity.slice(2), now, TTL, 20) === false);
check('площадь пересечения считается верно', autoAvoidOverlapArea({ left: 0, top: 0, right: 100, bottom: 100 }, { left: 50, top: 50, right: 200, bottom: 200 }) === 2500);

const viewport = { width: 1440, height: 960 };
const candidates = autoAvoidCandidates(viewport, 462, 260);
check('кандидаты только у краёв/углов и целиком в окне', candidates.length === 8
  && candidates.every((c) => c.x >= 0 && c.x <= 1440 - 462 && c.y >= 112 && c.y <= 960 - 260)
  && candidates.some((c) => c.name === 'top-right' && c.x === 978 && c.y === 112)
  && candidates.some((c) => c.name === 'bottom-right' && c.x === 978 && c.y === 700)
  && new Set(candidates.map((c) => c.name)).size === 8, JSON.stringify(candidates));

const boxA = { name: 'a', scoreBox: { left: 0, top: 0, right: 100, bottom: 100 } };
const boxB = { name: 'b', scoreBox: { left: 200, top: 0, right: 300, bottom: 100 } };
const boxC = { name: 'c', scoreBox: { left: 400, top: 0, right: 500, bottom: 100 } };
const boxD = { name: 'd', scoreBox: { left: 600, top: 0, right: 700, bottom: 100 } };
const obstacles = [{ left: 0, top: 0, right: 100, bottom: 100 }];
const recent = [{ rect: { left: 200, top: 0, right: 300, bottom: 100 }, ts: now - 1000 }];
const chosen = autoAvoidChoose([boxA, boxB, boxC, boxD], obstacles, recent, now, TTL);
check('выбирается самое спокойное свободное место', chosen?.candidate.name === 'c' && chosen.score === 0, JSON.stringify({ name: chosen?.candidate.name, score: chosen?.score }));
const expiredChosen = autoAvoidChoose([boxA, boxB], obstacles, [{ rect: { left: 200, top: 0, right: 300, bottom: 100 }, ts: now - TTL - 1 }], now, TTL);
check('старая активность не мешает выбрать свободное место', expiredChosen?.candidate.name === 'b' && expiredChosen.score === 0, JSON.stringify({ name: expiredChosen?.candidate.name, score: expiredChosen?.score }));
check('занятое место проигрывает свободному', autoAvoidScore(boxA.scoreBox, obstacles, [], now, TTL) > autoAvoidScore(boxC.scoreBox, obstacles, [], now, TTL));


const reserved = autoAvoidCandidates(viewport, 462, 260, 118);
check('авто-позиция оставляет место под индикатором снизу', reserved.every((c) => c.y <= 960 - 260 - 118) && reserved.find((c) => c.name === 'bottom-right')?.y === 582, JSON.stringify(reserved.map((c) => [c.name, c.y])));

// Регрессия 2.6.1: круговое меню у аватара и переключатели не считаются новой информацией и не заставляют Валеру убегать от указателя.
const effectStart = source.indexOf('// Авто-уход Валеры от новой информации');
const effectEnd = source.indexOf('//#endregion', effectStart);
const avoidBlock = effectStart >= 0 && effectEnd > effectStart ? source.slice(effectStart, effectEnd) : '';
check('авто-уход игнорирует круговое меню и переключатели Валеры', /const ownSelector = "[^"]*dsh-pet-radial[^"]*dsh-pet-sidebar-switches/.test(avoidBlock));
check('открытое круговое меню приостанавливает авто-уход', avoidBlock.includes('const MENU_SELECTOR = ".dsh-pet-menu, .dsh-pet-radial"') && avoidBlock.includes('querySelector(MENU_SELECTOR)'));
check('указатель на аватаре не запускает убегание', avoidBlock.includes('pointerOnPet') && avoidBlock.includes('addEventListener("pointermove"') && avoidBlock.includes('scheduleScan(500); return;'));
const cooldownMatch = avoidBlock.match(/const MOVE_COOLDOWN = (\d+);/);
check('переползание при уведомлениях не чаще раза в 15 с', Boolean(cooldownMatch && Number(cooldownMatch[1]) >= 10000), cooldownMatch ? cooldownMatch[1] + ' мс' : 'MOVE_COOLDOWN не найден');
const safeBox = { minX: 80, maxX: 1000, minY: 120, maxY: 600 };
const bounded = autoAvoidCandidates({ width: 1440, height: 960 }, 462, 260, 0, safeBox);
check('кандидаты авто-ухода внутри безопасной зоны под круговое меню', bounded.length === 8 && bounded.every((c) => c.x >= 80 && c.x <= 1000 && c.y >= 120 && c.y <= 600) && bounded[0].x === 80 && bounded[0].y === 120 && bounded[3].x === 978 && bounded[3].y === 600 && bounded[5].x === 978, JSON.stringify(bounded.map((c) => [c.name, c.x, c.y])));
const boundedReserved = autoAvoidCandidates({ width: 1440, height: 960 }, 462, 260, 118, safeBox);
check('безопасная зона авто-ухода учитывает резерв под индикатором', boundedReserved.every((c) => c.y <= 600), JSON.stringify(boundedReserved.map((c) => [c.name, c.y])));

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
process.exit(failed.length ? 1 : 0);
