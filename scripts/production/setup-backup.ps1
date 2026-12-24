# Run ONCE by the OWNER in their own window: chooses the folder and the passphrase, makes the first backup, and only
# if that worked adds the daily Windows task (13:00, or as soon as the laptop is on after that).
param([string]$Config = (Join-Path $env:LOCALAPPDATA 'SchoolERP\backup.json'), [string]$Runner = (Join-Path $PSScriptRoot 'backup.ps1'), [switch]$NoTask)
$ErrorActionPreference = 'Stop'
$base = $env:OneDrive; if (-not $base) { $base = [Environment]::GetFolderPath('MyDocuments') }
$default = Join-Path $base 'SchoolERP-Backups'
$folder = (Read-Host "Backup folder (press Enter for $default)").Trim()
if (-not $folder) { $folder = $default }
if (-not [IO.Path]::IsPathRooted($folder)) { throw 'Give a full path, for example E:\SchoolERP-Backups. Nothing was saved.' }
function Read-Secret($q) { $s = Read-Host $q -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
Write-Host 'Choose a backup passphrase (12 characters or more). Without it no backup can ever be opened.' -ForegroundColor Yellow
Write-Host 'Save it in your password manager or on paper, NOT in the backup folder.' -ForegroundColor Yellow
$a = Read-Secret 'Backup passphrase (hidden)'
if ($a.Length -lt 12) { throw 'Too short: use 12 characters or more. Nothing was saved.' }
if ($a -cne (Read-Secret 'Type it again')) { throw 'The two did not match. Nothing was saved.' }
New-Item -ItemType Directory -Force $folder, (Split-Path $Config) | Out-Null
@{ folder = $folder; passphrase = (ConvertTo-SecureString $a -AsPlainText -Force | ConvertFrom-SecureString) } | ConvertTo-Json | Set-Content $Config -Encoding UTF8
Write-Host 'Making the first backup...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Runner -Config $Config
if ($LASTEXITCODE -ne 0) { throw 'The first backup did not work, so the daily backup was not switched on. Send me the FAILED line above.' }
if (-not $NoTask) {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Runner`""
  $set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15)
  Register-ScheduledTask -TaskName 'SchoolERP daily backup' -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At '13:00') -Settings $set -Force | Out-Null
}
Write-Host "Done: backup saved in $folder. It now runs every day at 13:00." -ForegroundColor Green
