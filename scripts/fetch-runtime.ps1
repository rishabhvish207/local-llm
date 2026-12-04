param([switch]$WithCuda, [switch]$WithVulkan)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$project = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $project '.cache'
$runtime = Join-Path $project 'resources/llama/win32-x64'

function Install-Archive($Name, $Hash, $Destination) {
    New-Item -ItemType Directory -Force -Path $cache,$Destination | Out-Null
    $archive = Join-Path $cache $Name
    if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $Hash) {
        & curl.exe --fail --location --retry 3 --silent --show-error "https://github.com/ggml-org/llama.cpp/releases/download/b12900/$Name" --output $archive
        if ($LASTEXITCODE -ne 0) { throw "Cannot download $Name (curl exit $LASTEXITCODE)." }
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $Hash) { throw "$Name SHA-256 mismatch." }
    & tar.exe -xf $archive -C $Destination
    if ($LASTEXITCODE -ne 0) { throw "Cannot extract $Name." }
    if (!(Test-Path -LiteralPath (Join-Path $Destination 'llama-server.exe'))) { throw "llama-server.exe is missing in $Destination." }
}

Install-Archive 'llama-b12900-bin-win-cpu-x64.zip' 'a42bf47b04636cc41a7bde6f3c8da2ce42435d8d8f5403123dc172aaf64316cc' $runtime
Invoke-WebRequest -UseBasicParsing 'https://raw.githubusercontent.com/ggml-org/llama.cpp/b12900/LICENSE' -OutFile (Join-Path $runtime 'llama.cpp-LICENSE.txt')
& (Join-Path $runtime 'llama-server.exe') --version
if ($LASTEXITCODE -ne 0) { throw "llama-server --version exited with $LASTEXITCODE" }

if ($WithCuda) {
    $cuda = Join-Path $runtime 'cuda'
    Install-Archive 'llama-b12900-bin-win-cuda-12.4-x64.zip' '2425c09f4dfe5883c48130494448c01d76693b0d469f2ef8fa5be209a6d89039' $cuda
    Install-Archive 'cudart-llama-bin-win-cuda-12.4-x64.zip' '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6' $cuda
    Invoke-WebRequest -UseBasicParsing 'https://docs.nvidia.com/cuda/archive/12.4.1/pdf/EULA.pdf' -OutFile (Join-Path $cuda 'NVIDIA-CUDA-LICENSE.pdf')
}
if ($WithVulkan) {
    Install-Archive 'llama-b12900-bin-win-vulkan-x64.zip' '7434b12aca65439475cf5c91d7cc48d08c3e4ee13ca804aaab0dc21aae9e4585' (Join-Path $runtime 'vulkan')
}
