$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $project '.cache'
$runtime = Join-Path $project 'resources/llama/win32-x64'
$archive = Join-Path $cache 'llama-b12900-bin-win-cpu-x64.zip'
$hash = 'a42bf47b04636cc41a7bde6f3c8da2ce42435d8d8f5403123dc172aaf64316cc'
New-Item -ItemType Directory -Force -Path $cache,$runtime | Out-Null
if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $hash) {
    Invoke-WebRequest -UseBasicParsing 'https://github.com/ggml-org/llama.cpp/releases/download/b12900/llama-b12900-bin-win-cpu-x64.zip' -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw 'llama.cpp archive SHA-256 mismatch.' }
Expand-Archive -LiteralPath $archive -DestinationPath $runtime -Force
if (!(Test-Path -LiteralPath (Join-Path $runtime 'llama-server.exe'))) { throw 'The archive does not contain llama-server.exe at the expected path.' }
Invoke-WebRequest -UseBasicParsing 'https://raw.githubusercontent.com/ggml-org/llama.cpp/b12900/LICENSE' -OutFile (Join-Path $runtime 'llama.cpp-LICENSE.txt')
& (Join-Path $runtime 'llama-server.exe') --version
if ($LASTEXITCODE -ne 0) { throw "llama-server --version exited with $LASTEXITCODE" }
