param(
  [string]$Uv = '',
  [switch]$SkipModels
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $Uv) {
  $cmd = Get-Command uv -ErrorAction SilentlyContinue
  if ($cmd) { $Uv = $cmd.Source }
  elseif (Test-Path (Join-Path $env:USERPROFILE '.local\bin\uv.exe')) { $Uv = Join-Path $env:USERPROFILE '.local\bin\uv.exe' }
  else { throw 'uv не найден. Установите uv или передайте -Uv <путь к uv.exe>.' }
}
$venv = Join-Path $root '.venv'
$py = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path $py)) { & $Uv venv --python 3.11 $venv; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
Write-Host '[voice] torch CPU...'
& $Uv pip install --python $py 'torch==2.16.0+cpu' 'torchaudio==2.11.1+cpu' --index https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host '[voice] pipecat + pipecat-ru...'
& $Uv pip install --python $py 'pipecat-ai[local,silero]==1.19.0' 'pipecat-ru[gigaam,silero,accent]==0.1.0'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host '[voice] sherpa-onnx (wake-word streaming model)...'
& $Uv pip install --python $py 'sherpa-onnx==2.0.4'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host '[voice] GigaAM v3 (source) --no-deps...'
& $Uv pip install --python $py --no-deps 'gigaam @ git+https://github.com/salute-developers/GigaAM@323ca6982c2238f9a7dd728e769dce09e1bcb908'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $SkipModels) {
  Write-Host '[voice] Silero v5_6_ru: загрузка модели и проверка 5 тембров (первый запуск ~1–3 мин)...'
  Push-Location $root
  try { & $py (Join-Path $root 'check_silero.py'); $code = $LASTEXITCODE } finally { Pop-Location }
  if ($code -ne 0) { exit $code }
}
Write-Host '[voice] OK'
