import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundles = ['index.js', 'app.js', 'standalone.js'];
function dataBlock(name) {
  const src = fs.readFileSync(path.join(repo, 'lib', name), 'utf8');
  const a = src.indexOf('const FILE_COPY = [');
  const b = src.indexOf('const SILENT_TOOLS = new Set([');
  assert.ok(a > 0 && b > a, name + ': не найден блок tool-detail copy');
  return src.slice(a, b);
}
const COMMAND_KEYS = ['cd', 'set-location', 'ls', 'dir', 'get-childitem', 'cat', 'get-content', 'mkdir', 'new-item', 'rm', 'del', 'remove-item', 'mv', 'move-item', 'cp', 'copy-item', 'curl', 'invoke-webrequest', 'git', 'git status', 'git diff', 'git log', 'git add', 'git commit', 'git push', 'git pull', 'git fetch', 'git checkout', 'git switch', 'git branch', 'git merge', 'git rebase', 'git stash', 'git clone', 'git reset', 'git tag'];
const ARRAYS = ['FILE_COPY', 'WRITE_COPY', 'EDIT_COPY', 'GLOB_COPY', 'GREP_COPY', 'PRESENT_COPY', 'SKILL_COPY', 'SUBAGENT_COPY', 'COMMAND_FALLBACK', 'CD_COPY', 'LS_COPY', 'CAT_COPY', 'MKDIR_COPY', 'RM_COPY', 'MV_COPY', 'CP_COPY', 'CURL_COPY', 'CHECKOUT_COPY', 'GIT_COPY', 'GIT_STATUS_COPY', 'GIT_DIFF_COPY', 'GIT_LOG_COPY', 'GIT_ADD_COPY', 'GIT_COMMIT_COPY', 'GIT_PUSH_COPY', 'GIT_PULL_COPY', 'GIT_FETCH_COPY', 'GIT_BRANCH_COPY', 'GIT_MERGE_COPY', 'GIT_REBASE_COPY', 'GIT_STASH_COPY', 'GIT_CLONE_COPY', 'GIT_RESET_COPY', 'GIT_TAG_COPY'];

test('unknown-tool reply phrase removed from all active bundles', () => {
  for (const name of bundles) {
    const src = fs.readFileSync(path.join(repo, 'lib', name), 'utf8');
    assert.equal(src.includes('Для чего нужен этот инструмент'), false, name + ' still contains the phrase');
    assert.equal(src.includes('UNKNOWN_TOOL_LINE'), false, name + ' still references UNKNOWN_TOOL_LINE');
    assert.ok(src.includes('if (entry === void 0) return null;'), name + ' unknown tools must produce no bubble');
  }
});

test('комментарии инструментов: новые фразы в стиле Стэтхема во всех трёх бандлах', () => {
  const blocks = bundles.map((name) => [name, dataBlock(name)]);
  const [firstName, firstBlock] = blocks[0];
  for (const [name, block] of blocks) {
    assert.equal(block, firstBlock, name + ': блок данных должен совпадать с ' + firstName);
    for (const old of ['Перевернуться', 'Валера 39', 'Валера 38', 'Сосо', 'Да 4', 'Да 5', 'Да 6', 'Позвольте мне', 'Выполните команду', 'Попросить помощи', 'Оставьте это помощнику']) {
      assert.equal(block.includes(old), false, name + ': старый машинный перевод остался: ' + old);
    }
    for (const must of ['Гляну {target}. Без паники.', 'Запускаю {cmd}. Спокойно.', 'Работаю с git. Спокойно.', 'Команда длинновата. Выполняю.', 'Пишу {target}. Слова — дело.']) {
      assert.ok(block.includes(must), name + ': нет фразы ' + must);
    }
    for (const nameArr of ARRAYS) assert.ok(block.includes('const ' + nameArr + ' = ['), name + ': нет массива ' + nameArr);
    for (const key of COMMAND_KEYS) {
      const quoted = '\t' + JSON.stringify(key) + ': ';
      const bare = '\t' + key + ': ';
      assert.ok(block.includes(quoted) || block.includes(bare), name + ': потерян ключ команды ' + key);
    }
    // Все строковые литералы блока данных — короткие фразы; шаблоны с целью до 20 знаков влезают в TASK_TEXT_MAX=40.
    const literals = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse('"' + m[1] + '"'));
    assert.ok(literals.length > 80, name + ': мало строк в блоке данных');
    const templates = literals.filter((s) => /\{(?:target|cmd)\}/.test(s));
    assert.ok(templates.length >= 30, name + ': мало шаблонов с плейсхолдерами');
    for (const s of literals) {
      const rendered = s.replaceAll('{target}', 'x'.repeat(20)).replaceAll('{cmd}', 'x'.repeat(20));
      assert.ok(Array.from(rendered).length <= 40, name + ': строка длиннее 40 code points: ' + JSON.stringify(s));
      assert.equal(/\{(?!target\}|cmd\})/.test(s), false, name + ': неизвестный плейсхолдер: ' + s);
    }
    for (const s of templates) assert.ok(/^\{target\}$|\{target\}|\{cmd\}/.test(s), s);
  }
});
