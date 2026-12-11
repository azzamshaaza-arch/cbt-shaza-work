# Service 3: Student Favorites and Personalized Departures (Shaza)

## Endpoints

All four need `Authorization: Bearer <token>` (any logged-in user, students and admins). The user is **always** `req.user.userId` from the session, never from the body, query or URL.

| Method and path | Body / query | Success | Errors |
|---|---|---|---|
| `GET /api/favorites` | none | 200 `{ favorites: [ { stopId, name, lat, lng, available, savedAt, departures: [ {routeId, routeName, time, minutesAway, ...} ], announcements: [...] } ], announcements: [...] }` | 401 |
| `POST /api/favorites` | `{ "stopId": "ST-1" }` (only this field) | 201 `{ stopId, name, savedAt }` | 400 `INVALID_INPUT` / `FAVORITES_LIMIT` (max 20), 401, 404 `STOP_NOT_FOUND`, 409 `ALREADY_FAVORITE`, 415 |
| `DELETE /api/favorites/{stopId}` | none | 204 | 400, 401, 404 `FAVORITE_NOT_FOUND` |
| `GET /api/favorites/search?q=` | q is 1 to 50 characters | 200 `[ { stopId, name, lat, lng, saved } ]` (max 20) | 400, 401 |

## Data: `CbtFavorites`

| Attribute | Key | Notes |
|---|---|---|
| `userId` | partition key | from the session only |
| `stopId` | sort key | validated `^[A-Za-z0-9-]{1,40}$`, stop must exist and be active |
| `createdAt` | none | ISO time |

* **List** = one `Query` on `userId = :me`. It cannot return another user's items.
* **Add** = `PutItem` with `attribute_not_exists(stopId)`. Duplicates are impossible even with two requests at once, giving 409.
* **Remove** = `DeleteItem` with Key `{ userId: me, stopId }` and `attribute_exists(stopId)`, giving 404. Another user's favorite "does not exist" for the caller.
* IAM: the Lambda role can only `Query`, `PutItem` and `DeleteItem` on this one table (`infra/iam/cbt-api-policy.json`, Sid `Favorites`).

## Integration (cross-service calls)

| Function | Owner | Used for |
|---|---|---|
| `getStopById(id)` | Shehab, Service 1 | check that the stop exists and is active; the name and position for the card and map |
| `searchStops(q)` | Shehab, Service 1 | the search box |
| `getNextDepartures(stopId, now, 3)` | Aya, Service 2 | next 3 buses per saved stop (Cairo time, seasonal rule) |
| `getActiveAnnouncements({ stopIds, routeIds })` | Aya, Service 2 | delay / cancellation badges for saved stops and their routes |
| `requireAuth` | Shehab | every favorites route |
| `showStopsMap()` | Shehab (frontend) | map of saved stops |

The route page (Service 1) has a **☆ Save** button next to each stop for logged-in users.

## Security controls

| Threat | Control | Test |
|---|---|---|
| IDOR: reading or deleting another student's favorites | userId only from the session; it is the partition key in every call | two-student test (unit and live) |
| Mass assignment (`userId` in the body) | only `stopId` accepted, anything else gives 400 | unit and live |
| Injection (`{"$ne":null}`, `' OR 1=1`) | strict id regex; DynamoDB expressions with values, never string building | unit and live |
| Duplicate or abuse | conditional put (409), max 20 per user (400), body max 10 kb | unit |
| XSS through stop names or announcements | frontend uses `textContent` only; CSP `script-src 'self'` | jsdom test |
| Leaking data in logs | logs only `FAVORITE_ADDED` / `FAVORITE_REMOVED` with userId and stopId, never tokens | unit test |

## Tests

* `backend/test/favorites.test.js`: 9 API tests (401 on every route, add/409/list, validation, two-student IDOR, persistence across sessions, limit 20, search, departures and announcements, logs).
* `backend/test/favorites-frontend.test.js`: 4 jsdom tests (CSP and scripts, empty state, hostile strings shown as text, 409 message).
* `tests/s3-favorites-tests.ps1`: 20 live checks against Floci through API Gateway.

## Monitoring queries

```powershell
aws logs tail /aws/lambda/cbt-api --since 15m --format short
aws logs filter-log-events --log-group-name /aws/lambda/cbt-api --filter-pattern '"FAVORITE_ADDED"'
aws logs filter-log-events --log-group-name /aws/lambda/cbt-api --filter-pattern '"AUTH_REQUIRED"'
aws logs filter-log-events --log-group-name /aws/lambda/cbt-api --filter-pattern '"INTERNAL_ERROR"'
```

---

# Security Monitor (Shaza)

Admin-only page `monitor.html` (nav link **Security**) and API:

| Method and path | Result | Errors |
|---|---|---|
| `GET /api/admin/monitor` | `{ failedLogins, lockedSubjects, topIps[], targetedAccounts[] (masked emails), adminChangesToday, recentAdminChanges[], alerts[] }` for the last 15 minutes | 401, 403 |
| `GET /api/admin/audit-logs?day=YYYY-MM-DD` | `{ day, items[] }`: admin changes of that day, newest first, max 50 | 400, 401, 403 |

* **Data:** reuses `CbtLoginAttempts` (Shehab's rate limiter writes one item per failed login per IP and per email) and `CbtAuditLog`. No new table.
* **Alert rule:** a subject with 5 or more failures in 15 minutes (the point where the limiter blocks it) raises "Possible brute-force attack" (IP) or "Account targeted" (email).
* **Privacy:** emails are masked (`v***@uni.test`); passwords are never stored or logged.
* **IAM change:** `dynamodb:Scan` added on `CbtLoginAttempts` only.

## CloudWatch metric filters and alarms (in `infra/setup-floci.ps1`)

| Metric (namespace CBT) | From log lines | Alarm | Fires when |
|---|---|---|---|
| `FailedLogins` | `"LOGIN_FAILED"` | `cbt-failed-logins` | 5 or more in 5 minutes |
| `LoginLockouts` | `"RATE_LIMITED"` | `cbt-brute-force` | 1 or more in 5 minutes |

The live demo is `tests/brute-force-demo.ps1`. Honest note for the report: Floci stores the metric filters and alarms; if it does not evaluate them into the ALARM state, the in-app Security Monitor is the working detector and the alarms show how it would run on real AWS.

## Tests

* `backend/test/monitor.test.js`: 6 tests (401/403, quiet state, real brute force through the login API raising the alert with a masked email, 15-minute window, audit by day and date validation, masking).
* `backend/test/monitor-frontend.test.js`: 2 jsdom tests (student denied, alert and tables rendered as text).
