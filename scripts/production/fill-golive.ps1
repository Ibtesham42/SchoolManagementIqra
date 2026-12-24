# Run by the OWNER in their own window. Fills the four empty lines of .env.golive: the two Production addresses come
# from the signed-in Neon CLI, the admin login is typed in. Values are never shown and go nowhere else.
param([string]$File = (Join-Path $PSScriptRoot '..\..\.env.golive'), [string]$Neon = 'neon.cmd')
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $File)) { throw '.env.golive not found' }

function Get-Address([string[]]$Extra, [string]$HostStart) {
  $out = & $Neon connection-string br-bitter-frog-aoz82lf7 --project-id flat-field-93552132 --database-name neondb --role-name neondb_owner @Extra
  $url = ($out | Where-Object { $_ -match '^postgres' } | Select-Object -First 1)
  if (-not $url) { throw 'Neon gave no address. Run "neon login" and try again.' }
  if (([Uri]$url).Host.Split('.')[0] -ne $HostStart) { throw 'This is not the Production address. Nothing was saved.' }
  return $url.Trim() -replace 'sslmode=require', 'sslmode=verify-full'
}
$values = @{}
$values['PROD_DATABASE_URL'] = Get-Address @('--pooled') 'ep-green-queen-ao8dwj1v-pooler'
$values['PROD_DIRECT_URL'] = Get-Address @() 'ep-green-queen-ao8dwj1v'
$values['PROD_ADMIN_USERNAME'] = (Read-Host 'Choose the admin username').Trim()
$secure = Read-Host 'Choose the admin password (hidden while you type)' -AsSecureString
$values['PROD_ADMIN_PASSWORD'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
foreach ($k in $values.Keys) {
  if (-not $values[$k]) { throw "$k is empty. Nothing was saved." }
  if ($values[$k].Contains("'")) { throw "$k must not contain a single quote. Nothing was saved." }
}
$lines = Get-Content $File | ForEach-Object {
  $name = ($_ -split '=', 2)[0]
  if ($values.ContainsKey($name)) { "$name='$($values[$name])'" } else { $_ }
}
[IO.File]::WriteAllLines((Resolve-Path $File).Path, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
Write-Host 'Done: .env.golive is filled.' -ForegroundColor Green
