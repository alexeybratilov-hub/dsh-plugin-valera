# Установка dsh-plugin-valera — голосовой питомец и агент-компаньон для DSH

Пакет: `dsh-plugin-valera` · версия `2.10.0` · совместимость с DSH `^0.4.0-rc.1`. Для DSH 0.4 требуется Node.js 24.22.3+ (или 26.13.1+).

## Требования

- Windows 10/11 x64 для десктопного питомца и electron-helper; Node.js 24+ для DSH 0.4.
- Для голосовых функций — Python 3.10+ и локальные движки/модели из репозитория (`engine/voice/setup-voice.ps1`); тяжёлые модели и venv в git и release `.tgz` не входят.
- Для работы с ИИ-провайдерами используются ваши ключи/аккаунты DSH; плагин не содержит встроенных ключей.

## 1. Установка из GitHub Release (рекомендуется)

1. Скачайте на странице релизов
   [`dsh-plugin-valera-2.10.0.tgz`](https://github.com/alexeybratilov-hub/dsh-plugin-valera/releases/latest) и файл
   `SHA256SUMS` из того же релиза.
2. Проверьте целостность архива. В PowerShell:

   ```powershell
   $file = '.\dsh-plugin-valera-2.10.0.tgz'
   (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
   Select-String -Path .\SHA256SUMS -Pattern ([regex]::Escape('dsh-plugin-valera-2.10.0.tgz'))
   ```

   Строка в `SHA256SUMS` должна содержать тот же SHA-256 (сравнение без учёта регистра).
   В Linux/macOS: `sha256sum -c SHA256SUMS`.
3. Установите пакет в профиль DSH (обычно `desktop`):

   ```powershell
   dsh plugin --profile desktop add .\dsh-plugin-valera-2.10.0.tgz
   ```

   Для другого профиля замените `desktop` на его имя. Если команда `dsh` недоступна в PATH, используйте Plugin Manager в DSH (Plugins → добавить плагин → локальный путь) или `plugin_manager` `action: install_bundle` с абсолютным путём к распакованной папке/архиву.
4. Перезапустите DSH (для клиентских плагинов также обновите страницу). В Plugins или через `plugin_manager list_plugins` убедитесь, что строка плагина активна (`active`).
5. Проверьте работу:
   - После установки в Plugins активна строка `dsh-plugin-valera`; в боковой панели есть «Валера», открывается окно/настройки питомца.
   - `npm run test:valera` — 121 тест.

## 2. Установка из исходников

```powershell
git clone https://github.com/alexeybratilov-hub/dsh-plugin-valera.git
cd dsh-plugin-valera
dsh plugin --profile desktop add .
```

Для разработки/сборки: npm run test:valera (121 тест); node --check lib/index.js lib/client.js; npm run build — подготовка пакета (в репозитории может отсутствовать `src` для части скриптов).

## 3. Что нужно знать после установки

- После установки перезапустите DSH; «Валера» появится в боковой панели и настройках.
- Это форк upstream-проекта `PC2005-cloud/dsh-pet` (лицензия MIT); авторство и сторонние лицензии сохранены в `LICENSE` и `NOTICE.md`.
- Голосовые движки и модели настраиваются отдельно по README; локальные данные питомца хранятся вне репозитория (обычно в `~/.dsh/dsh-pet`).

## 4. Обновление и удаление

- **Обновление из релиза:** скачайте новый `.tgz` и `SHA256SUMS`, проверьте хеш. Если DSH не предлагает обновить пакет сам, удалите старую версию и установите новую:

  ```powershell
  dsh plugin --profile desktop remove dsh-plugin-valera
   dsh plugin --profile desktop add .\dsh-plugin-valera-2.10.0.tgz
  ```

  Пользовательские данные плагина при этом обычно сохраняются (см. раздел «Безопасность и данные»).
- **Обновление из git:** `git pull` в каталоге плагина, затем `dsh plugin --profile desktop add .` или перезагрузка профиля.
- **Удаление:** `dsh plugin --profile desktop remove dsh-plugin-valera`; при необходимости удалите данные плагина вручную (см. ниже).

## 5. Безопасность и данные

- Не публикуйте свои файлы `~/.dsh/dsh-pet`, сохранённые диалоги/память, скриншоты и голосовые записи.
- Голосовые/сетевые функции используют ваши локальные настройки и ключи; не вкладывайте ключи в `assets/config.jsonc`.

## 6. Проверка и разработка

- После установки в Plugins активна строка `dsh-plugin-valera`; в боковой панели есть «Валера», открывается окно/настройки питомца.
- `npm run test:valera` — 121 тест.
- npm run test:valera (121 тест); node --check lib/index.js lib/client.js; npm run build — подготовка пакета (в репозитории может отсутствовать `src` для части скриптов).

## Лицензия

MIT. См. файл [LICENSE](LICENSE) в репозитории.
