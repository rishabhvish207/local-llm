param([Parameter(Mandatory=$true)][string]$BaselineInstaller)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $project
$baseline = (Resolve-Path -LiteralPath $BaselineInstaller).ProviderPath
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
$latest = Join-Path $project "release/LocalLLM-$version-Windows-x64-Setup.exe"
$sandbox = Join-Path $project ('.cache/upgrade-smoke-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $sandbox 'install'
$existing = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
    Get-ItemProperty | Where-Object DisplayName -eq 'LocalLLM'
if ($existing) { throw 'An existing per-user LocalLLM installation is present. Use an isolated Windows account for this test.' }
New-Item -ItemType Directory -Path $sandbox -Force | Out-Null
$env:LOCALLLM_UPGRADE_BASELINE_VERSION = (Get-Item -LiteralPath $baseline).VersionInfo.ProductVersion
$env:LOCALLLM_UPGRADE_TARGET_VERSION = $version
$env:LOCALLLM_UPGRADE_ROOT = $sandbox
$env:LOCALLLM_EXE = Join-Path $install 'LocalLLM.exe'
$env:LOCALLLM_TEST_MODEL = Join-Path $project '.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf'

function Install-Isolated($installer) {
    $process = Start-Process -FilePath $installer -ArgumentList "/S /D=$install" -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath $env:LOCALLLM_EXE)) { throw "Installer smoke failed with exit $($process.ExitCode)" }
}

try {
    Install-Isolated $baseline
    $env:LOCALLLM_UPGRADE_PHASE = 'seed'
    node --test test/upgrade.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Baseline could not create test user data.' }
    Install-Isolated $latest
    $env:LOCALLLM_UPGRADE_PHASE = 'verify'
    node --test test/upgrade.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'The updated application could not open the baseline workspace.' }
} finally {
    $uninstaller = Join-Path $install 'Uninstall LocalLLM.exe'
    if (Test-Path -LiteralPath $uninstaller) {
        $remove = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
        if ($remove.ExitCode -ne 0 -or (Test-Path -LiteralPath $env:LOCALLLM_EXE)) { throw 'The temporary upgrade installation did not uninstall.' }
    }
}
$checks = Get-Content -Raw -LiteralPath (Join-Path $sandbox 'expected.json') | ConvertFrom-Json
foreach ($path in @($checks.model.path, (Join-Path $sandbox 'profile/workspace.sqlite'))) {
    if (!(Test-Path -LiteralPath $path)) { throw 'User data did not survive the isolated uninstall.' }
}
Write-Output 'Upgrade and uninstall preserved the test workspace database and managed model.'
