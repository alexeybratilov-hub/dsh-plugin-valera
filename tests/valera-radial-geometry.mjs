// Геометрия компактного кругового меню Валеры и безопасного положения у краёв экрана.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8');
function block(begin, end) {
  const start = source.indexOf(begin);
  const stop = source.indexOf(end, start);
  assert.ok(start >= 0 && stop > start, `contract block ${begin} not found`);
  return source.slice(start, stop);
}
const radial = block('//#valera-radial-layout-begin', '//#valera-radial-layout-end');
const placement = block('//#valera-placement-contract-begin', '//#valera-placement-contract-end');
const sandbox = {};
vm.createContext(sandbox);
vm.runInNewContext(radial + '\n' + placement + `
this.api = { RADIAL_ITEM_W, RADIAL_ITEM_H, RADIAL_ITEM_GAP, RADIAL_SAFE_PAD, radialAngle, radialRequiredRadius, radialLayoutExtents, valeraRadialGuard, valeraSafePlacementBox, valeraFigureBox, clampReachableBox, petRootStyle, clampAxis };
`, sandbox, { filename: 'valera-radial-geometry.js' });
const api = sandbox.api;
const SIZE = 250;
const VW = 1920;
const VH = 1200;
const viewport = { width: VW, height: VH };
const halfW = SIZE / 2;
const stageH = SIZE * 9 / 16;
const bottomPad = stageH * 30 / 360;
const half = { w: halfW, h: stageH / 2 };

test('компактные кнопки 88×60 и радиус не даёт им перекрыть квадратный аватар 140×140', () => {
  assert.equal(api.RADIAL_ITEM_W, 88);
  assert.equal(api.RADIAL_ITEM_H, 60);
  assert.ok(source.includes('width:88px;height:60px;padding:4px;'));
  assert.ok(api.RADIAL_ITEM_W < 96 && api.RADIAL_ITEM_H < 78, 'кнопки компактнее прежних 96×78');
  const halfWFigure = 70;
  const halfHFigure = 70;
  const radius = api.radialRequiredRadius(halfWFigure, halfHFigure, 7);
  const worst = api.valeraRadialGuard(SIZE, 7);
  assert.ok(radius > halfWFigure + api.RADIAL_ITEM_W / 2, `radius ${radius} too small`);
  assert.ok(radius < worst.radius, `actual radius ${radius} should be compact vs worst ${worst.radius}`);
  for (let i = 0; i < 7; i++) {
    const angle = api.radialAngle(i, 7);
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    const box = { left: x - api.RADIAL_ITEM_W / 2, right: x + api.RADIAL_ITEM_W / 2, top: y - api.RADIAL_ITEM_H / 2, bottom: y + api.RADIAL_ITEM_H / 2 };
    const overlap = box.right > -halfWFigure && box.left < halfWFigure && box.bottom > -halfHFigure && box.top < halfHFigure;
    assert.equal(overlap, false, `item ${i} overlaps avatar: ${JSON.stringify(box)}`);
  }
});

test('запас у краёв вмещает худший случай и меню при квадратном аватаре', () => {
  const guard = api.valeraRadialGuard(SIZE, 7);
  const safe = api.valeraSafePlacementBox(SIZE, viewport);
  assert.ok(safe.minX > 0 && safe.minY > 0, 'Valera не должна прижиматься к верхнему/левому краю');
  assert.ok(safe.maxX < VW - SIZE && safe.maxY < VH - stageH, 'Valera не должна прижиматься к нижнему/правому краю');
  const anchorXAtMin = safe.minX + halfW;
  const anchorXAtMax = safe.maxX + halfW;
  const anchorYAtMin = safe.minY + bottomPad + stageH / 2;
  const anchorYAtMax = safe.maxY + bottomPad + stageH / 2;
  assert.ok(anchorXAtMin - guard.marginLeft >= -1e-6);
  assert.ok(VW - anchorXAtMax - guard.marginRight >= -1e-6);
  assert.ok(anchorYAtMin - guard.marginTop >= -1e-6);
  assert.ok(VH - anchorYAtMax - guard.marginBottom >= -1e-6);
  const radius = api.radialRequiredRadius(70, 70, 7);
  const ext = api.radialLayoutExtents(radius, 7);
  for (const anchorX of [anchorXAtMin, anchorXAtMax]) {
    assert.ok(anchorX - ext.left >= api.RADIAL_SAFE_PAD, 'меню слева не должно выходить за экран');
    assert.ok(anchorX + ext.right <= VW - api.RADIAL_SAFE_PAD, 'меню справа не должно выходить за экран');
  }
  for (const anchorY of [anchorYAtMin, anchorYAtMax]) {
    assert.ok(anchorY - ext.top >= api.RADIAL_SAFE_PAD, 'меню сверху не должно выходить за экран');
    assert.ok(anchorY + ext.bottom <= VH - api.RADIAL_SAFE_PAD, 'меню снизу не должно выходить за экран');
  }
  // Проверка на реальном текущем окне 1920×1200: меню квадратного аватара остаётся внутри с запасом.
  assert.ok(anchorXAtMax + ext.right <= VW - api.RADIAL_SAFE_PAD);
});

test('углы, ручная позиция и clamp не подводят Валеру к краю ближе безопасной зоны', () => {
  const safe = api.valeraSafePlacementBox(SIZE, viewport);
  const topRight = api.petRootStyle(null, viewport, half, { corner: 'top-right', margin: { x: 48, y: 120 }, size: SIZE });
  const x1 = parseFloat(topRight.left), y1 = parseFloat(topRight.top);
  assert.equal(topRight.right, 'auto'); assert.equal(topRight.bottom, 'auto');
  assert.ok(x1 >= safe.minX - 1e-6 && x1 <= safe.maxX + 1e-6, `x ${x1} вне safe`);
  assert.ok(y1 >= safe.minY - 1e-6 && y1 <= safe.maxY + 1e-6, `y ${y1} вне safe`);
  assert.ok(x1 < VW - SIZE - 48, 'top-right сдвинут внутрь от правого края');
  const bottomLeft = api.petRootStyle(null, viewport, half, { corner: 'bottom-left', margin: { x: 0, y: 0 }, size: SIZE });
  assert.equal(parseFloat(bottomLeft.left), safe.minX);
  const custom = api.petRootStyle({ rx: 1, ry: 1 }, viewport, half, { corner: 'top-right', margin: { x: 0, y: 0 }, size: SIZE });
  assert.equal(parseFloat(custom.left), safe.maxX);
  assert.equal(parseFloat(custom.top), safe.maxY);
  const clamped = api.clampReachableBox({ x: -999, y: 99999 }, viewport, { size: SIZE });
  assert.equal(clamped.x, safe.minX);
  assert.ok(Math.abs(clamped.y - safe.maxY) < 1e-6);
});

test('valeraFigureBox учитывает object-fit: contain и возвращает центр реального изображения', () => {
  const fakeImg = { naturalWidth: 512, naturalHeight: 512, getBoundingClientRect: () => ({ left: 100, top: 50, width: SIZE, height: stageH }) };
  const stage = { querySelector: (sel) => sel === '.dsh-pet-capybara' ? fakeImg : null };
  const box = api.valeraFigureBox(stage);
  assert.ok(box && box.width > 0 && Math.abs(box.width - stageH) < 1e-6);
  assert.ok(Math.abs(box.left + box.width / 2 - (100 + SIZE / 2)) < 1e-6);
  assert.ok(Math.abs(box.top + box.height / 2 - (50 + stageH / 2)) < 1e-6);
});

test('все траектории Валеры (полёт, прогулка, следование) используют безопасную зону меню', () => {
  assert.match(source, /const safe = valeraSafePlacementBox\(metrics\.size, viewport\);/);
  assert.match(source, /const safeBox = petSize > 0 \? clampReachableBox\(box, viewport, \{ size: petSize \}\) : box;/);
  assert.match(source, /const target = clampReachableBox\(centerToBox\(\{[\s\S]{0,120}\}, viewport, half\), viewport, \{ size: half\.w \* 2 \}\);/);
  assert.match(source, /const safePlacement = valeraSafePlacementBox\(rootRect\.width, viewport\);/);
});

test('фон пункта меню непрозрачный, hover подсвечивает только рамку', () => {
  const itemRule = (source.match(/\.dsh-pet-radial__item\{[^}]*\}/) || [''])[0];
  const hoverRule = (source.match(/\.dsh-pet-radial__item:hover,\.dsh-pet-radial__item:focus-visible\{[^}]*\}/) || [''])[0];
  assert.ok(itemRule.includes('background:#24272e'), 'у кнопки должен быть явный непрозрачный фон');
  assert.ok(itemRule.includes('color:#f1f3f5'), 'текст должен иметь явный контрастный цвет');
  assert.ok(!/background/.test(hoverRule), 'hover не должен менять фон: ' + hoverRule);
  assert.ok(hoverRule.includes('border-color') && hoverRule.includes('inset 0 0 0 1px'), 'hover должен подсвечивать рамку: ' + hoverRule);
  assert.ok(!/dsw-alias-interactive-bg-hover/.test(hoverRule), 'прозрачная тема-переменная не должна участвовать в hover');
});
