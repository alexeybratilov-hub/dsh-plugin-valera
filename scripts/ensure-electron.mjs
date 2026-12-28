#!/usr/bin/env node
/**
 * Валера Electron Загрузите и распакуйте в $DSH_HOME/electron (По умолчанию ~/.dsh/electron), для настольных компьютеров Helper использовать. 
 *
 * Загрузите в @electron/get (URL Собрать, Зеркало, SHA256 Проверка, Повторное использование кэша), Разархивируйте и передайте
 * @electron-internal/extract-zip (чистый Node + native, Межплатформенная обработка symlink и разрешения, Не зависит от системы unzip/tar). 
 * Нет управления версиями, Не очищать старые версии, Ни подтянуться Helper: Если исполняемый файл уже существует, используйте его как есть и верните напрямую.. 
 * Версия и изображение могут быть переопределены переменными среды., Основной каталог диска: DSH_HOME Решение, Подробности см. README. 
 * всегда должно быть: Подтвердите, что исполняемый файл действительно существует после распаковки., В противном случае это будет расценено как сбой и выход.. 
 * @module dsh-pet/scripts/ensure-electron
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { downloadArtifact } from '@electron/get';
import extract from '@electron-internal/extract-zip';

const HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh');
const VERSION = process.env.DSH_PET_ELECTRON_VERSION || '45.5.0';
const MIRROR = process.env.DSH_PET_ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
const TARGET_DIR = resolve(HOME, 'electron');

const PLAT = process.platform;
const ELECTRON_REL =
  PLAT === 'win32'
    ? 'electron.exe'
    : PLAT === 'darwin'
      ? join('Electron.app', 'Contents', 'MacOS', 'Electron')
      : 'electron';
const EXE = join(TARGET_DIR, ELECTRON_REL);

/** Обязательно Electron Займите позицию: Существование и повторное использование, В противном случае загрузите, распакуйте и проверьте исполняемый файл..  */
async function main() {
  if (existsSync(EXE)) {
    console.log(EXE);
    return;
  }

  console.log(`[ensure-electron] Electron not found, downloading v${VERSION} (${PLAT}-${process.arch}) ...`);
  mkdirSync(TARGET_DIR, { recursive: true });

  const zipPath = await downloadArtifact({
    version: `v${VERSION}`,
    artifactName: 'electron',
    // platform/arch Не прошло: @electron/get Автоматический вывод с использованием хост-платформы и архитектуры
    mirrorOptions: { mirror: MIRROR.replace(/\/$/, '') + '/' },
    downloadOptions: { quiet: true },
  });
  await extract(zipPath, { dir: TARGET_DIR });
  if (!existsSync(EXE)) {
    throw new Error(`Electron zip extracted, but ${ELECTRON_REL} not found`);
  }
  console.log(EXE);
}

main().catch((error) => {
  console.error(`[ensure-electron] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
