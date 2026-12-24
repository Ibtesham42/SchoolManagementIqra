# Restore test, run by the OWNER in their own window: puts the newest Production backup into an EMPTY database on a
# temporary Neon branch and compares every table. Production is never contacted. The address comes from the signed-in
# Neon CLI, stays in memory and is never shown. The passphrase is typed by hand on purpose: it proves that it was kept.
param([Parameter(Mandatory)][string]$Branch, [Parameter(Mandatory)][string]$Endpoint, [string]$Database = 'restore_test', [string]$Config = (Join-Path $env:LOCALAPPDATA 'SchoolERP\backup.json'), [string]$Neon = 'neon.cmd', [Security.SecureString]$Passphrase)
$ErrorActionPreference = 'Stop'
$result = Join-Path (Split-Path $Config) 'restore-test.txt'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$lines = @(); $ok = $false
try {
  if ($Branch -eq 'br-bitter-frog-aoz82lf7' -or $Endpoint -eq 'ep-green-queen-ao8dwj1v') { throw 'This is Production. Nothing was done.' }
  $folder = (Get-Content $Config -Raw | ConvertFrom-Json).folder
  $file = Get-ChildItem $folder -Filter 'school-*.scbak' | Sort-Object Name | Select-Object -Last 1
  if (-not $file) { throw "No backup was found in $folder." }
  Write-Host "Backup: $($file.Name)"
  if (-not $Passphrase) { $Passphrase = Read-Host 'Your backup passphrase (hidden)' -AsSecureString }
  $pass = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($Passphrase))
  Push-Location $project
  try {
    $env:SCHOOLERP_BACKUP_PASSPHRASE = $pass
    $lines = @(& node 'node_modules\tsx\dist\cli.mjs' 'scripts\production-backup.ts' check --from $file.FullName)
    if ($LASTEXITCODE -ne 0) { throw 'The backup did not open. Check the passphrase and run this again.' }
    $url = (& $Neon connection-string $Branch --project-id flat-field-93552132 --database-name $Database --role-name neondb_owner | Where-Object { $_ -match '^postgres' } | Select-Object -First 1)
    if (-not $url) { throw 'Neon gave no address. Run "neon login" and try again.' }
    $url = $url.Trim() -replace 'sslmode=require', 'sslmode=verify-full'
    $u = [Uri]$url
    if ($u.Host.Split('.')[0] -ne $Endpoint -or $u.AbsolutePath -ne "/$Database") { throw 'The address is not the temporary test database. Nothing was written.' }
    Write-Host 'Creating the tables in the temporary database...'
    $env:DIRECT_URL = $url
    try { & node 'node_modules\prisma\build\index.js' migrate deploy | Select-Object -Last 2 | ForEach-Object { Write-Host $_ }; $code = $LASTEXITCODE } finally { Remove-Item Env:DIRECT_URL -ErrorAction SilentlyContinue }
    if ($code -ne 0) { throw 'The tables could not be created.' }
    Write-Host 'Restoring and comparing...'
    $env:SCHOOLERP_RESTORE_URL = $url; $env:SCHOOLERP_RESTORE_BRANCH = $Branch; $env:SCHOOLERP_RESTORE_ENDPOINT = $Endpoint
    $lines = @(& node 'node_modules\tsx\dist\cli.mjs' 'scripts\production-backup.ts' restore --from $file.FullName)
    $ok = ($LASTEXITCODE -eq 0)
  } finally {
    Remove-Item Env:SCHOOLERP_BACKUP_PASSPHRASE, Env:SCHOOLERP_RESTORE_URL, Env:SCHOOLERP_RESTORE_BRANCH, Env:SCHOOLERP_RESTORE_ENDPOINT -ErrorAction SilentlyContinue
    Pop-Location
  }
} catch { $lines += "FAILED: $($_.Exception.Message -replace 'postgres(ql)?://\S+', '<url>')" }
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm'
@("$stamp file $($file.Name) branch $Branch") + $lines | Set-Content $result -Encoding UTF8
$lines | Where-Object { $_ -match '^(OK|FAILED)' } | ForEach-Object { if ($ok) { Write-Host $_ -ForegroundColor Green } else { Write-Host $_ -ForegroundColor Red } }
if ($ok) { Write-Host 'Done: the restore test passed.' -ForegroundColor Green; exit 0 }
exit 1
