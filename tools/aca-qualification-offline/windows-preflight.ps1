$ErrorActionPreference='Stop'
# Offline only. No credential retrieval, network connection or compute wake.
$root=$PSScriptRoot
$psql='C:\Program Files\PostgreSQL\18\bin\psql.exe'
if (!(Test-Path -LiteralPath $psql -PathType Leaf)) { throw 'Recorded PostgreSQL client path unavailable' }
& node --test (Join-Path $root 'qualification.test.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Offline harness tests failed' }
Write-Output 'OFFLINE PASS; hosted execution disabled pending independent teardown and protected connection verification.'
