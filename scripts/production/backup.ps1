# Daily Production backup (started by Windows Task Scheduler, or by hand). Set up once with setup-backup.ps1.
# The address comes from the signed-in Neon CLI at run time and the passphrase from Windows' protected storage
# (readable only by this Windows user). Neither is shown or written anywhere.
# Open a backup:  backup.ps1 -Mode check -File <full path>
param([ValidateSet('run', 'check', 'restore')][string]$Mode = 'run', [string]$File, [string]$Config = (Join-Path $env:LOCALAPPDATA 'SchoolERP\backup.json'), [string]$Neon = 'neon.cmd', [string]$Script = (Join-Path $PSScriptRoot '..\production-backup.ts'))
$ErrorActionPreference = 'Stop'
$cfg = Get-Content $Config -Raw | ConvertFrom-Json
$dest = $cfg.folder
$log = Join-Path $dest 'backup-log.txt'
$alarm = Join-Path $dest 'BACKUP-FAILED.txt'
$ok = $false
try {
  if ($Mode -eq 'run') {
    $out = & $Neon connection-string br-bitter-frog-aoz82lf7 --project-id flat-field-93552132 --database-name neondb --role-name neondb_owner
    $url = ($out | Where-Object { $_ -match '^postgres' } | Select-Object -First 1)
    if (-not $url) { throw 'Neon gave no address. Run "neon login" and try again.' }
    $env:SCHOOLERP_BACKUP_URL = $url.Trim() -replace 'sslmode=require', 'sslmode=verify-full'
    $rest = @('run', '--dest', $dest)
  } else { $rest = @($Mode, '--from', $File) }
  $secure = ConvertTo-SecureString $cfg.passphrase
  $env:SCHOOLERP_BACKUP_PASSPHRASE = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  $project = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
  Push-Location $project
  try { $lines = & node (Join-Path $project 'node_modules\tsx\dist\cli.mjs') (Resolve-Path $Script).Path @rest; $ok = ($LASTEXITCODE -eq 0) } finally { Pop-Location }
} catch { $lines = @("FAILED: $($_.Exception.Message -replace 'postgres(ql)?://\S+', '<url>')") }
finally { Remove-Item Env:SCHOOLERP_BACKUP_PASSPHRASE, Env:SCHOOLERP_BACKUP_URL -ErrorAction SilentlyContinue }
if ($Mode -ne 'run') { $lines | ForEach-Object { Write-Host $_ }; if ($ok) { exit 0 } else { exit 1 } }
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm'
$lines | ForEach-Object { Add-Content $log "$stamp $_" -Encoding UTF8; Write-Host $_ }
if ($ok) { if (Test-Path $alarm) { Remove-Item $alarm }; exit 0 }
Set-Content $alarm "$stamp The last school backup did NOT work. Details: backup-log.txt" -Encoding UTF8
exit 1
