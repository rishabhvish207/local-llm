$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$cache = Join-Path (Split-Path -Parent $PSScriptRoot) '.cache'
$filename = 'SmolLM2-135M-Instruct-Q4_K_M.gguf'
$target = Join-Path $cache $filename
$hash = '2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d'
New-Item -ItemType Directory -Force -Path $cache | Out-Null
if (!(Test-Path -LiteralPath $target) -or (Get-FileHash -LiteralPath $target).Hash -ne $hash) {
    $url = "https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/09816acd5d99df7be770d85ea30822623dab342c/${filename}?download=true"
    Invoke-WebRequest -UseBasicParsing $url -OutFile "$target.partial"
    if ((Get-Item -LiteralPath "$target.partial").Length -ne 105454432 -or (Get-FileHash -LiteralPath "$target.partial").Hash -ne $hash) {
        throw 'Starter GGUF size or SHA-256 mismatch.'
    }
    Move-Item -LiteralPath "$target.partial" -Destination $target -Force
}
Get-Item -LiteralPath $target | Select-Object Name,Length
