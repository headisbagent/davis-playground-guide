param()

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$nodeVersion = '24.22.1'
$archiveName = "node-v$nodeVersion-win-x64.zip"
$expectedHash = 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5'
$toolsDir = Join-Path $repo '.tools'
$nodeDir = Join-Path $toolsDir "node-v$nodeVersion-win-x64"
$nodeExe = Join-Path $nodeDir 'node.exe'

if (-not (Test-Path -LiteralPath $nodeExe)) {
  New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
  $archive = Join-Path $toolsDir $archiveName
  if (-not (Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest -Uri "https://nodejs.org/dist/v$nodeVersion/$archiveName" -OutFile $archive -UseBasicParsing
  }
  $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) { throw 'Node.js archive checksum did not match the official release manifest.' }
  Expand-Archive -LiteralPath $archive -DestinationPath $toolsDir -Force
}

& $nodeExe --version
if ($LASTEXITCODE -ne 0) { throw 'Local Node.js runtime could not start.' }
Write-Output "Node: $nodeExe"
Write-Output "npm: $(Join-Path $nodeDir 'node_modules\npm\bin\npm-cli.js')"
