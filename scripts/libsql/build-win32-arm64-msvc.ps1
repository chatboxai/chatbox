# Builds the libsql Node binding for Windows ARM64 and writes it to
# native/libsql-win32-arm64-msvc/index.node.
# Run on Windows ARM64 with rustup, Git, and Visual Studio 2022 Build Tools
# (MSVC ARM64 tools, C++ CMake tools, C++ Clang tools, Windows 11 SDK).
# Each run builds in a new short directory under the system drive root,
# because CMake's MSBuild try-compile paths exceed the Windows 260-character
# path limit under %TEMP%. The script removes only the directory it created.
$ErrorActionPreference = 'Stop'

$LibsqlJsVersion = '0.5.22'
$Target = 'aarch64-pc-windows-msvc'
$RepositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$OutputDirectory = Join-Path $RepositoryRoot 'native\libsql-win32-arm64-msvc'
$BuildDirectory = Join-Path $env:SystemDrive ('lsb-' + [guid]::NewGuid().ToString('N').Substring(0, 8))

$VsWhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$VsPath = & $VsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.ARM64 -property installationPath
if (-not $VsPath) { throw 'Visual Studio with the MSVC ARM64 build tools is required.' }
$CMakeBin = Join-Path $VsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin'
if (-not (Test-Path (Join-Path $CMakeBin 'cmake.exe'))) { throw 'Visual Studio C++ CMake tools are required.' }
$ClangBin = Join-Path $VsPath 'VC\Tools\Llvm\ARM64\bin'
if (-not (Test-Path (Join-Path $ClangBin 'clang.exe'))) { throw 'Visual Studio C++ Clang tools are required (ring assembles its AArch64 code with clang).' }
$GitCommand = Get-Command git -ErrorAction Stop
$GitUsrBin = Join-Path (Split-Path (Split-Path $GitCommand.Source)) 'usr\bin'
if (-not (Test-Path (Join-Path $GitUsrBin 'cp.exe'))) { throw 'Git for Windows usr\bin (cp.exe) is required by the libsql-ffi build script.' }
$env:PATH = "$CMakeBin;$ClangBin;$env:USERPROFILE\.cargo\bin;$env:PATH;$GitUsrBin"

if (Test-Path -LiteralPath $BuildDirectory) { throw "Build directory $BuildDirectory already exists." }
New-Item -ItemType Directory -Path $BuildDirectory | Out-Null

Push-Location $BuildDirectory
try {
  git clone --depth 1 --branch "v$LibsqlJsVersion" https://github.com/tursodatabase/libsql-js.git $BuildDirectory
  if ($LASTEXITCODE -ne 0) { throw 'git clone failed' }
  rustup target add $Target
  if ($LASTEXITCODE -ne 0) { throw 'rustup target add failed' }
  cargo build --release --locked --target $Target
  if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
  Copy-Item (Join-Path $BuildDirectory "target\$Target\release\libsql_js.dll") (Join-Path $OutputDirectory 'index.node') -Force
  Copy-Item (Join-Path $BuildDirectory 'LICENSE') (Join-Path $OutputDirectory 'LICENSE') -Force
} finally {
  Pop-Location
  Remove-Item -LiteralPath $BuildDirectory -Recurse -Force -ErrorAction SilentlyContinue
}

$Hash = (Get-FileHash -Algorithm SHA256 (Join-Path $OutputDirectory 'index.node')).Hash.ToLowerInvariant()
Write-Output "Built libsql $LibsqlJsVersion for $Target"
Write-Output "sha256 $Hash"
