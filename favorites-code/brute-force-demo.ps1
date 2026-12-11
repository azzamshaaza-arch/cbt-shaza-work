# tests/brute-force-demo.ps1  (Shaza)  -  live demo of brute-force detection on Floci.
#   1) logs in as admin FIRST (the attack below blocks this computer's IP for 15 minutes)
#   2) sends 6 wrong passwords for a made-up account -> 5 x 401, then 429 (rate limiter)
#   3) shows the Security Monitor alert, the CloudWatch log lines and the alarms
# Usage:  . .\infra\vars.ps1 ;  .\tests\brute-force-demo.ps1
# Runs against OUR app only. The admin password is typed at the prompt and never printed or saved.
param([string]$Api = $API_URL)
if (-not $Api) { Write-Host "Run  . .\infra\vars.ps1  first, or pass -Api" -ForegroundColor Red; exit 1 }
$env:AWS_PROFILE = "floci"
$tmpIn = Join-Path $env:TEMP "bf-in.json"; $tmpOut = Join-Path $env:TEMP "bf-out.json"
function Post([string]$Path, [string]$Json) {
  [IO.File]::WriteAllText($tmpIn, $Json)
  $code = & curl.exe -s -o $tmpOut -w "%{http_code}" -X POST -H "Content-Type: application/json" --data-binary "@$tmpIn" "$Api$Path"
  Remove-Item $tmpIn -ErrorAction SilentlyContinue
  return @{ Status = [int]$code; Body = (Get-Content $tmpOut -Raw) }
}

Write-Host "== 1. Admin login (before the attack)" -ForegroundColor Cyan
$email = Read-Host "Admin email"
$secure = Read-Host "Admin password" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
$login = Post "/api/auth/login" (@{ email = $email; password = $plain } | ConvertTo-Json -Compress)
$plain = $null
if ($login.Status -ne 200) { Write-Host "Admin login failed ($($login.Status)). If you see 429, wait 15 minutes." -ForegroundColor Red; exit 1 }
$token = ($login.Body | ConvertFrom-Json).token
Write-Host "Admin logged in."

Write-Host "`n== 2. Attack: 6 wrong passwords for attacker-target@cbt.test" -ForegroundColor Cyan
for ($i = 1; $i -le 6; $i++) {
  $r = Post "/api/auth/login" ("{`"email`":`"attacker-target@cbt.test`",`"password`":`"Guess-$i-wrong`"}")
  $color = if ($r.Status -eq 429) { "Yellow" } else { "Gray" }
  Write-Host ("attempt {0}: HTTP {1}" -f $i, $r.Status) -ForegroundColor $color
}

Write-Host "`n== 3. Security Monitor (GET /api/admin/monitor)" -ForegroundColor Cyan
$m = & curl.exe -s -H "Authorization: Bearer $token" "$Api/api/admin/monitor" | ConvertFrom-Json
$m.alerts | ForEach-Object { Write-Host ("ALERT: " + $_.message) -ForegroundColor Red }
Write-Host ("failed logins: {0}   blocked IPs/accounts: {1}" -f $m.failedLogins, $m.lockedSubjects)

Write-Host "`n== 4. CloudWatch Logs" -ForegroundColor Cyan
Start-Sleep -Seconds 3
aws logs filter-log-events --log-group-name /aws/lambda/cbt-api --filter-pattern '"RATE_LIMITED"' --query "events[-3:].message" --output text
Write-Host "`n== 5. CloudWatch alarms" -ForegroundColor Cyan
aws cloudwatch describe-alarms --alarm-names cbt-failed-logins cbt-brute-force --query "MetricAlarms[].{Alarm:AlarmName,State:StateValue,Metric:MetricName,Threshold:Threshold}" --output table
Write-Host "`nNote: this computer's IP is now blocked from logging in for 15 minutes (that is the protection working)." -ForegroundColor Yellow
Remove-Item $tmpOut -ErrorAction SilentlyContinue
