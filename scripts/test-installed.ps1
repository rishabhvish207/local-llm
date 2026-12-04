param([switch]$WithModel, [switch]$WithDownload, [switch]$WithCatalog, [switch]$WithReasoning, [switch]$WithVoice, [switch]$WithDictation, [switch]$WithVision, [switch]$WithResearch, [switch]$WithGpu, [switch]$Screenshots)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $project
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
$installer = Join-Path $project "release/LocalLLM-$version-Windows-x64-Setup.exe"
$install = Join-Path $project ('.cache/install-smoke-' + [guid]::NewGuid().ToString('N'))
$existingUninstallers = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
    Get-ItemProperty | Where-Object DisplayName -eq 'LocalLLM'
if ($existingUninstallers) { throw 'A per-user LocalLLM installation already exists. Use its executable for the desktop test instead.' }
$run = Start-Process -FilePath $installer -ArgumentList "/S /D=$install" -Wait -PassThru -WindowStyle Hidden
if ($run.ExitCode -ne 0) { throw "Installer exited with $($run.ExitCode)" }
$env:LOCALLLM_EXE = Join-Path $install 'LocalLLM.exe'
if ($WithGpu) { $env:LOCALLLM_TEST_GPU = '1' }
if ($WithModel -or $WithGpu) { $env:LOCALLLM_TEST_MODEL = Join-Path $project '.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf' }
if ($WithDownload) { $env:LOCALLLM_TEST_DOWNLOAD = '1' }
if ($WithCatalog) { $env:LOCALLLM_TEST_CATALOG = '1' }
if ($WithReasoning) { $env:LOCALLLM_TEST_REASONING = Join-Path $project '.cache/Qwen3-0.6B-Q4_K_M.gguf' }
if ($WithVoice) { $env:LOCALLLM_TEST_VOICE = '1' }
if ($WithDictation) { $env:LOCALLLM_TEST_DICTATION = '1' }
if ($WithVision) {
    $env:LOCALLLM_TEST_VISION = Join-Path $project '.cache/SmolVLM-256M-Instruct-Q8_0.gguf'
    $env:LOCALLLM_TEST_PROJECTOR = Join-Path $project '.cache/mmproj-SmolVLM-256M-Instruct-Q8_0.gguf'
}
if ($WithResearch) { $env:LOCALLLM_TEST_RESEARCH = '1' }
if ($Screenshots) { $env:LOCALLLM_SCREENSHOTS = '1' }
$uninstaller = Join-Path $install 'Uninstall LocalLLM.exe'
try {
    if (!(Test-Path -LiteralPath $env:LOCALLLM_EXE)) { throw 'The installer did not create LocalLLM.exe at the requested destination.' }
    & npm.cmd run test:desktop
    if ($LASTEXITCODE -ne 0) { throw "Installed desktop smoke exited with $LASTEXITCODE" }
} finally {
    if (Test-Path -LiteralPath $uninstaller) {
        $remove = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
        if ($remove.ExitCode -ne 0) { throw "Uninstaller exited with $($remove.ExitCode)" }
        if (Test-Path -LiteralPath $env:LOCALLLM_EXE) { throw 'Installed executable was still present after uninstall.' }
        Write-Output 'Per-user test installation removed successfully.'
    }
}
