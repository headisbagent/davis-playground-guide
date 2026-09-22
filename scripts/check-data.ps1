param(
  [string]$DataFile = (Join-Path $PSScriptRoot "..\data\playgrounds.js")
)

$ErrorActionPreference = "Stop"
$resolvedDataFile = (Resolve-Path -LiteralPath $DataFile).Path
$content = Get-Content -LiteralPath $resolvedDataFile -Raw

$idMatches = [regex]::Matches($content, '(?m)^\s{6}id:\s*"([^"]+)",')
$ids = @($idMatches | ForEach-Object { $_.Groups[1].Value })

if ($ids.Count -eq 0) {
  throw "No top-level playground records found in $resolvedDataFile"
}

$duplicates = @($ids | Group-Object | Where-Object { $_.Count -gt 1 })
if ($duplicates.Count -gt 0) {
  $names = ($duplicates | ForEach-Object { $_.Name }) -join ", "
  throw "Duplicate playground IDs: $names"
}

if ($ids -notcontains 'walnut-park-playgrounds' -or $ids -notcontains 'walnut-park-south-playground') {
  throw "Walnut Park North and South must each have a top-level playground profile"
}
if (-not $content.Contains('name: "Walnut Park North Playground"') -or -not $content.Contains('name: "Walnut Park South Playground"')) {
  throw "Walnut Park profile names are missing"
}
if ($content.Contains('id: "walnut-north"') -or $content.Contains('id: "walnut-south"')) {
  throw "Walnut Park still has child play-area pins instead of separate profiles"
}

$coordinateMatches = [regex]::Matches(
  $content,
  'coordinates:\s*\{\s*lat:\s*(-?\d+(?:\.\d+)?),\s*lng:\s*(-?\d+(?:\.\d+)?)\s*\}'
)

foreach ($match in $coordinateMatches) {
  $latitude = [double]$match.Groups[1].Value
  $longitude = [double]$match.Groups[2].Value
  if ($latitude -lt 38 -or $latitude -gt 39 -or $longitude -lt -123 -or $longitude -gt -121) {
    throw "Coordinate outside the expected Davis region: $latitude, $longitude"
  }
}

$obsoleteNames = @(
  'Covell Greenbelt Playground',
  'Boat Park Playground',
  'Rosecreek Greenbelt Playground',
  'Evergreen Greenbelt – Tree Memorial Playground',
  'Wildhorse Mini Park Playground',
  'Northstar Pocket Park Playground',
  'Southfield Greenbelt Play Area'
)

foreach ($name in $obsoleteNames) {
  if ($content.Contains("name: `"$name`"")) {
    throw "Obsolete playground name still present: $name"
  }
}

$childPointCount = [regex]::Matches($content, '(?m)^\s{8}\{\s*id:\s*"[^"]+",\s*label:').Count
$parentWithChildPointsCount = [regex]::Matches($content, '(?m)^\s{6}playAreas:\s*\[').Count
$markerCount = $ids.Count - $parentWithChildPointsCount + $childPointCount

Write-Output "Data check passed"
Write-Output "  Playground records: $($ids.Count)"
Write-Output "  Child play-area points: $childPointCount"
Write-Output "  Expected visible markers: $markerCount"
Write-Output "  Coordinate records checked: $($coordinateMatches.Count)"
