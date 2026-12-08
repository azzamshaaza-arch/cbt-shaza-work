# Campus Bus Tracker - full Floci setup (run from the repo root, Floci must be running)
# Usage:  .\infra\setup-floci.ps1
# Safe to re-run: every step skips what already exists.
# Never put real secrets in this file. The session secret is generated at run time.

$ErrorActionPreference = "Continue"
# Make sure aws is found even in a fresh PowerShell window
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User") + ";C:\Program Files\Amazon\AWSCLIV2"
if (-not (Get-Command aws -ErrorAction SilentlyContinue)) { Write-Host "aws CLI not found - install it or open a new terminal" -ForegroundColor Red; exit 1 }
$env:AWS_PROFILE = "floci"
$Account = "000000000000"
$Region  = "us-east-1"

function Step($t) { Write-Host "`n=== $t ===" -ForegroundColor Cyan }

# 1. IAM role + least-privilege policy
Step "IAM"
aws iam create-role --role-name cbt-api-role --assume-role-policy-document file://infra/iam/trust-policy.json 2>$null | Out-Null
aws iam create-policy --policy-name cbt-api-access --policy-document file://infra/iam/cbt-api-policy.json 2>$null | Out-Null
aws iam attach-role-policy --role-name cbt-api-role --policy-arn "arn:aws:iam::${Account}:policy/cbt-api-access"
aws iam list-attached-role-policies --role-name cbt-api-role --output table

# 2. Secrets Manager (value generated here, never saved in the repo)
Step "Secrets Manager"
aws secretsmanager describe-secret --secret-id cbt/config 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $s = [Convert]::ToBase64String($b)
  $tmp = "$env:TEMP\cbt-secret.json"
  [IO.File]::WriteAllText($tmp, "{`"SESSION_SECRET`":`"$s`",`"APP_NAME`":`"campus-bus-tracker`"}")
  aws secretsmanager create-secret --name cbt/config --description "Campus Bus Tracker app config" --secret-string "file://$tmp" | Out-Null
  Remove-Item $tmp
  Write-Host "secret created"
} else { Write-Host "secret exists" }

# 3. Lambda (zip + create or update code)
Step "Lambda"
Push-Location backend
if (Test-Path lambda.zip) { Remove-Item lambda.zip }
tar -a -cf lambda.zip app.js lambda.js package.json node_modules
Pop-Location
aws lambda get-function --function-name cbt-api 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  aws lambda create-function --function-name cbt-api --runtime nodejs24.x --handler lambda.handler `
    --role "arn:aws:iam::${Account}:role/cbt-api-role" --zip-file fileb://backend/lambda.zip --timeout 10 `
    --environment "Variables={CORS_ORIGINS=http://localhost:4566,NODE_ENV=production}" | Out-Null
} else {
  aws lambda update-function-code --function-name cbt-api --zip-file fileb://backend/lambda.zip | Out-Null
}
aws lambda wait function-active-v2 --function-name cbt-api
aws lambda wait function-updated-v2 --function-name cbt-api

# 4. CloudWatch Logs retention + error alarm
Step "CloudWatch"
aws logs create-log-group --log-group-name /aws/lambda/cbt-api 2>$null
aws logs put-retention-policy --log-group-name /aws/lambda/cbt-api --retention-in-days 14
aws cloudwatch put-metric-alarm --alarm-name cbt-api-errors --namespace AWS/Lambda --metric-name Errors `
  --dimensions Name=FunctionName,Value=cbt-api --statistic Sum --period 60 --evaluation-periods 1 --threshold 1 `
  --comparison-operator GreaterThanOrEqualToThreshold --treat-missing-data notBreaching

# 5. API Gateway HTTP API (reuse if it exists)
Step "API Gateway"
$API_ID = aws apigatewayv2 get-apis --query "Items[?Name=='cbt-http-api'].ApiId | [0]" --output text
if (-not $API_ID -or $API_ID -eq "None") {
  $API_ID = aws apigatewayv2 create-api --name cbt-http-api --protocol-type HTTP --query ApiId --output text
  $INT_ID = aws apigatewayv2 create-integration --api-id $API_ID --integration-type AWS_PROXY `
    --integration-uri "arn:aws:lambda:${Region}:${Account}:function:cbt-api" --payload-format-version 2.0 --query IntegrationId --output text
  aws apigatewayv2 create-route --api-id $API_ID --route-key "GET /api/health" --target "integrations/$INT_ID" | Out-Null
  aws apigatewayv2 create-stage --api-id $API_ID --stage-name '$default' --auto-deploy | Out-Null
  aws lambda add-permission --function-name cbt-api --statement-id apigw-invoke --action lambda:InvokeFunction `
    --principal apigateway.amazonaws.com --source-arn "arn:aws:execute-api:${Region}:${Account}:$API_ID/*" | Out-Null
}
$API_URL = "http://$API_ID.execute-api.localhost.floci.io:4566"
[IO.File]::WriteAllText("$PWD\infra\vars.ps1", "`$API_ID = `"$API_ID`"`n`$API_URL = `"$API_URL`"`n")
Write-Host "API_URL = $API_URL"

# 6. S3 frontend (only frontend files are public)
Step "S3"
aws s3 mb s3://cbt-web 2>$null
aws s3api put-public-access-block --bucket cbt-web --public-access-block-configuration "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false"
aws s3api put-bucket-policy --bucket cbt-web --policy file://infra/s3-policy.json
aws s3 website s3://cbt-web --index-document index.html
[IO.File]::WriteAllText("$PWD\frontend\config.js", "window.API_URL = '$API_URL';`n")
aws s3 sync frontend s3://cbt-web --delete

# 7. Smoke test
Step "Check"
curl.exe -s "$API_URL/api/health"
Write-Host "`nOpen http://localhost:4566/cbt-web/index.html"
