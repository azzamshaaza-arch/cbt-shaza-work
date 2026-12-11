# tests/s3-favorites-tests.ps1  (Shaza)  -  Service 3 live API tests on Floci: normal, invalid and security cases.
# Prints PASS / FAIL per case. Screenshot the output for evidence/ and docs/security-tests.md.
#
# Usage (PowerShell, from the repo root, after .\infra\setup-floci.ps1 and npm run seed:demo):
#   . .\infra\vars.ps1
#   .\tests\s3-favorites-tests.ps1                 # against Floci ($API_URL)
#   .\tests\s3-favorites-tests.ps1 -Api http://localhost:3000   # against your PC
# Runs against OUR app only. Creates two test students (passwords below are test-only values).
param([string]$Api = $API_URL)
if (-not $Api) { Write-Host "Run  . .\infra\vars.ps1  first, or pass -Api" -ForegroundColor Red; exit 1 }

$script:Pass = 0; $script:Fail = 0
$tmpOut = Join-Path $env:TEMP "s3-out.json"; $tmpIn = Join-Path $env:TEMP "s3-in.json"

function Req([string]$Method, [string]$Path, [string]$Token = "", [string]$Json = "", [string]$ContentType = "application/json") {
  $args = @("-s", "-o", $tmpOut, "-w", "%{http_code}", "-X", $Method, "$Api$Path")
  if ($Token) { $args += @("-H", "Authorization: Bearer $Token") }
  if ($Json)  { [IO.File]::WriteAllText($tmpIn, $Json); $args += @("-H", "Content-Type: $ContentType", "--data-binary", "@$tmpIn") }
  $status = & curl.exe @args
  $body = if (Test-Path $tmpOut) { Get-Content $tmpOut -Raw } else { "" }
  return @{ Status = [int]$status; Body = "$body" }
}
function Check([string]$Name, [int]$Want, $R, [string]$Contains = "") {
  if ($R.Status -eq $Want -and (-not $Contains -or $R.Body.Contains($Contains))) {
    Write-Host "PASS  [$($R.Status)] $Name" -ForegroundColor Green; $script:Pass++
  } else {
    Write-Host "FAIL  [$($R.Status), wanted $Want $Contains] $Name" -ForegroundColor Red
    Write-Host ("      body: " + $R.Body.Substring(0, [Math]::Min(200, $R.Body.Length))); $script:Fail++
  }
}
function Login([string]$Email, [string]$Password, [string]$Name) {
  Req POST /api/auth/register "" ("{`"email`":`"$Email`",`"password`":`"$Password`",`"name`":`"$Name`"}") | Out-Null
  $r = Req POST /api/auth/login "" ("{`"email`":`"$Email`",`"password`":`"$Password`"}")
  return ($r.Body | ConvertFrom-Json).token
}

Write-Host "== Setup: two students"
$A = Login "s3-student-a@cbt.test" "Fav-Test-Only-1" "Student A"
$B = Login "s3-student-b@cbt.test" "Fav-Test-Only-2" "Student B"
if (-not $A -or -not $B) { Write-Host "Login failed - is the API up and seeded?" -ForegroundColor Red; exit 1 }
# start clean (ignore 404s)
foreach ($t in @($A, $B)) { foreach ($s in @("ST-1", "ST-2")) { Req DELETE "/api/favorites/$s" $t | Out-Null } }

Write-Host "`n== Normal cases"
Check "empty list for a new user" 200 (Req GET /api/favorites $A) '"favorites":[]'
Check "A saves Main Gate (ST-1)" 201 (Req POST /api/favorites $A '{"stopId":"ST-1"}') "Main Gate"
Check "A saves Library (ST-2)" 201 (Req POST /api/favorites $A '{"stopId":"ST-2"}')
Check "A lists favorites with departures" 200 (Req GET /api/favorites $A) '"departures"'
Check "search marks saved stops" 200 (Req GET "/api/favorites/search?q=main" $A) '"saved":true'
Check "A removes Library" 204 (Req DELETE /api/favorites/ST-2 $A)

Write-Host "`n== Invalid input"
Check "duplicate save -> 409" 409 (Req POST /api/favorites $A '{"stopId":"ST-1"}') "ALREADY_FAVORITE"
Check "unknown stop -> 404" 404 (Req POST /api/favorites $A '{"stopId":"ST-999"}') "STOP_NOT_FOUND"
Check "bad id 'a b c' -> 400" 400 (Req POST /api/favorites $A '{"stopId":"a b c"}')
Check "NoSQL-style object id -> 400" 400 (Req POST /api/favorites $A '{"stopId":{"$ne":null}}')
Check "missing stopId -> 400" 400 (Req POST /api/favorites $A '{}')
Check "not JSON content type -> 415" 415 (Req POST /api/favorites $A 'stopId=ST-1' 'text/plain')
Check "remove something not saved -> 404" 404 (Req DELETE /api/favorites/ST-2 $A) "FAVORITE_NOT_FOUND"
Check "search without q -> 400" 400 (Req GET "/api/favorites/search?q=" $A)

Write-Host "`n== Security"
Check "no token -> 401" 401 (Req GET /api/favorites)
Check "fake token -> 401" 401 (Req GET /api/favorites ("f" * 64))
Check "B cannot see A's favorites" 200 (Req GET /api/favorites $B) '"favorites":[]'
Check "B cannot delete A's favorite -> 404" 404 (Req DELETE /api/favorites/ST-1 $B)
Check "A still has ST-1 after B's attempt" 200 (Req GET /api/favorites $A) '"ST-1"'
Check "userId in body is refused -> 400" 400 (Req POST /api/favorites $B '{"stopId":"ST-2","userId":"someone-else"}')

Remove-Item $tmpOut, $tmpIn -ErrorAction SilentlyContinue
Write-Host "`n$script:Pass passed, $script:Fail failed"
if ($script:Fail) { exit 1 }
