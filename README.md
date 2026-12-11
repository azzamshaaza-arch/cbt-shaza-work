# Campus Bus Tracker â€“ Shaza's Proof of Work

**Module:** Cloud Computing & Cloud Security (26CSCN29H) â€“ Group 11
**Team:** Shaza Hany, Shehab Eldin, Aya Mohamed
**My role:** Deployment and cloud infrastructure on Floci, plus the Favorites feature

Main team repository: https://github.com/azzamshaaza-arch/Cloud-Bus-Tracker
My branch: `shaza`

---

## What I built

| Area | What I did | Where |
|---|---|---|
| Local cloud | Ran Floci (local AWS emulator) with Docker Compose | `infra/floci/docker-compose.yml` |
| IAM | Role `cbt-api-role` that only Lambda can assume, plus the least-privilege policy `cbt-api-access` (exact table, secret and log-group ARNs, no wildcards on actions) | `infra/iam/` |
| Backend starter | Express app with `/api/health`, run locally (`server.js`) and on Lambda (`lambda.js` via serverless-http) | `backend/` |
| Lambda | Function `cbt-api` (nodejs24.x, 10 s timeout) | `infra/setup-floci.ps1` |
| API Gateway | HTTP API `cbt-http-api`, Lambda proxy integration, explicit routes only | `infra/setup-floci.ps1` |
| S3 | Bucket `cbt-web` hosting the frontend. Public read only on frontend objects; public ACLs stay blocked | `infra/s3-policy.json`, `frontend/` |
| Secrets Manager | Secret `cbt/config`. The value is generated at deploy time and never stored in Git | `infra/setup-floci.ps1` |
| CloudWatch | Log group `/aws/lambda/cbt-api` with 14-day retention, plus the alarm `cbt-api-errors` on Lambda errors | `infra/setup-floci.ps1` |
| Versions and rollback | Published version 1 with alias `live`. Rollback = point `live` at an earlier version | see below |
| Automation | One idempotent script that rebuilds the whole stack on Floci | `infra/setup-floci.ps1` |
| Load testing | k6, 10 virtual users for 70 s against API Gateway | `tests/load/health-load.js` |

## Architecture

```
Browser
  â”‚  http://localhost:4566/cbt-web/index.html
  â–¼
S3 bucket cbt-web (frontend only)
  â”‚  fetch(API_URL + "/api/health")
  â–¼
API Gateway HTTP API cbt-http-api
  â”‚  AWS_PROXY integration
  â–¼
Lambda cbt-api (Express via serverless-http)
  â”‚  role cbt-api-role, least privilege
  â”œâ”€â”€â–º DynamoDB Cbt* tables
  â”œâ”€â”€â–º Secrets Manager cbt/config
  â””â”€â”€â–º CloudWatch Logs /aws/lambda/cbt-api â”€â”€â–º alarm cbt-api-errors
```

## Security decisions

1. **Least privilege:** the Lambda role can only reach the named Cbt* tables, the `cbt/config` secret and its own log group.
2. **No secrets in Git:** the repositories are public. `.env`, `lambda.zip`, `node_modules` and `out.json` are git-ignored, and the session secret is generated at random during deployment.
3. **S3 exposure limited:** only `s3:GetObject` on frontend files is public. Public ACLs remain blocked.
4. **CORS restricted** to the frontend origin. The Express `x-powered-by` header is disabled, and the JSON body limit is 10 kb.
5. **Branch protection on `main`:** changes need a pull request with one approval.
6. **Monitoring:** 14-day log retention and an alarm on Lambda errors.

## Results

| Check | Result |
|---|---|
| `/api/health` on my PC | `runtime: pc` |
| Lambda invoke | `statusCode 200`, `runtime: lambda` |
| Through API Gateway (curl) | `runtime: lambda` |
| S3 page in the browser | "API status: ok (lambda)" |
| k6 load test | 495 requests, **0% failed**, p95 = **63 ms** (threshold 800 ms) |

Note: the k6 max of about 10 s is the Lambda **cold start** on the first request. All later requests were fast.

## How to reproduce

```powershell
cd infra\floci; docker compose up -d; cd ..\..
Set-ExecutionPolicy -Scope Process Bypass
.\infra\setup-floci.ps1
. .\infra\vars.ps1
k6 run -e API_URL=$API_URL tests/load/health-load.js
```

## Rollback

```powershell
aws lambda publish-version --function-name cbt-api --description "new release"
aws lambda update-alias --function-name cbt-api --name live --function-version 2   # release
aws lambda update-alias --function-name cbt-api --name live --function-version 1   # rollback
```

## Evidence

All screenshots are in the `evidence/` folder.

## Commit history (main repo, branch `shaza`)

- chore: add Floci docker compose setup
- feat(infra): least-privilege IAM role and policy for the API Lambda
- feat(deploy): starter Express app and cbt-api Lambda on Floci
- feat(deploy): API Gateway HTTP API cbt-http-api with Lambda proxy
- feat(deploy): S3 frontend cbt-web calling API Gateway, plus evidence
- feat(deploy): secrets, logs, alarm, versions and one-command Floci setup
- test(load): k6 load test on API Gateway health endpoint

## Work log

| Date | Work |
|---|---|
| 08/12/2026 | Repo, branches and protection. Floci setup, IAM, Lambda, API Gateway, S3, Secrets Manager, CloudWatch, versions, setup script, k6 |
| 11/12/2026 | Service 3 Favorites (API, page, 13 tests, 20 live security tests), merged Aya's Service 2, Floci redeploy |
| _next_ | Report section and demo rehearsal |