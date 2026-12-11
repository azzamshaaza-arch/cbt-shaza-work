// Shaza: Security Monitor tests. Command-level DynamoDB fake, like test/api.test.js.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { db, T } = require('../db');
const { sha256 } = require('../services/auth');
const { maskEmail } = require('../services/monitor');
const app = require('../app');

const originalSend = db.send;
const tables = new Map();
const keys = { [T.users]: ['email'], [T.sessions]: ['tokenHash'], [T.loginAttempts]: ['subject', 'at'], [T.auditLog]: ['day', 'at'] };
const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
const key = (name, item) => JSON.stringify(keys[name].map(k => item[k]));
const save = (name, item) => table(name).set(key(name, item), structuredClone(item));

db.send = async command => {
  const p = command.input, name = command.constructor.name, t = table(p.TableName), vals = p.ExpressionAttributeValues || {};
  if (name === 'GetCommand') return { Item: structuredClone(t.get(key(p.TableName, p.Key))) };
  if (name === 'PutCommand') { save(p.TableName, p.Item); return {}; }
  if (name === 'QueryCommand' && p.TableName === T.loginAttempts) {
    return { Items: [...t.values()].filter(x => x.subject === vals[':s'] && x.at >= vals[':since']).slice(0, p.Limit) };
  }
  if (name === 'ScanCommand' && p.TableName === T.loginAttempts) return { Items: [...t.values()].filter(x => x.at >= vals[':since']) };
  if (name === 'QueryCommand' && p.TableName === T.auditLog) return { Items: [...t.values()].filter(x => x.day === vals[':d']) };
  throw new Error('Unexpected command ' + name + ' on ' + p.TableName);
};
after(() => { db.send = originalSend; });

const adminToken = 'a'.repeat(64), studentToken = 'b'.repeat(64);
beforeEach(() => {
  tables.clear();
  for (const [role, token] of [['admin', adminToken], ['student', studentToken]]) {
    save(T.users, { email: role + '@example.test', userId: role, name: role, role });
    save(T.sessions, { tokenHash: sha256(token), email: role + '@example.test', userId: role, expiresAt: Math.floor(Date.now() / 1000) + 7200 });
  }
});
const monitor = token => request(app).get('/api/admin/monitor').set('Authorization', 'Bearer ' + token);

test('monitor and audit logs are admin only: 401 without token, 403 for a student', async () => {
  await request(app).get('/api/admin/monitor').expect(401);
  await request(app).get('/api/admin/audit-logs').expect(401);
  assert.equal((await monitor(studentToken).expect(403)).body.error.code, 'FORBIDDEN');
  await request(app).get('/api/admin/audit-logs').set('Authorization', 'Bearer ' + studentToken).expect(403);
});

test('quiet system: no alerts, zero counts', async () => {
  const r = await monitor(adminToken).expect(200);
  assert.equal(r.body.failedLogins, 0); assert.equal(r.body.lockedSubjects, 0); assert.deepEqual(r.body.alerts, []);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('brute force: 6 wrong logins -> 5 x 401 then 429, monitor raises an alert with a masked email', async () => {
  for (let i = 0; i < 5; i++) {
    await request(app).post('/api/auth/login').send({ email: 'victim@uni.test', password: 'Wrong-pass-' + i }).expect(401);
  }
  await request(app).post('/api/auth/login').send({ email: 'victim@uni.test', password: 'Wrong-pass-x' }).expect(429);
  const r = (await monitor(adminToken).expect(200)).body;
  assert.equal(r.failedLogins, 5);
  assert.equal(r.topIps[0].failures, 5); assert.equal(r.topIps[0].locked, true);
  assert.deepEqual(r.targetedAccounts, [{ account: 'v***@uni.test', failures: 5, locked: true }]);
  assert.ok(r.alerts.some(a => a.type === 'BRUTE_FORCE_IP' && /Possible brute-force attack/.test(a.message)));
  assert.ok(r.alerts.some(a => a.type === 'ACCOUNT_TARGETED'));
  assert.ok(!JSON.stringify(r).includes('victim@uni.test'));       // full address never shown
  assert.ok(!JSON.stringify(r).includes('Wrong-pass'));            // passwords are never stored
});

test('attempts older than 15 minutes are ignored', async () => {
  const old = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  for (let i = 0; i < 6; i++) save(T.loginAttempts, { subject: 'ip#198.51.100.7', at: old + '#' + i });
  const r = (await monitor(adminToken).expect(200)).body;
  assert.equal(r.failedLogins, 0); assert.deepEqual(r.alerts, []);
});

test('admin changes today and audit-logs by day, newest first, day validated', async () => {
  const now = new Date(), day = now.toISOString().slice(0, 10);
  save(T.auditLog, { day, at: '2000-01-01T08:00:00.000Z#1', timestamp: day + 'T08:00:00.000Z', userId: 'admin', action: 'ROUTE_CREATED', resource: 'RT-1' });
  save(T.auditLog, { day, at: '2000-01-01T09:00:00.000Z#2', timestamp: day + 'T09:00:00.000Z', userId: 'admin', action: 'STOP_UPDATED', resource: 'ST-1' });
  save(T.auditLog, { day: '2026-01-01', at: 'x#3', timestamp: '2026-01-01T09:00:00.000Z', userId: 'admin', action: 'OLD', resource: 'X' });
  const m = (await monitor(adminToken).expect(200)).body;
  assert.equal(m.adminChangesToday, 2); assert.equal(m.recentAdminChanges[0].action, 'STOP_UPDATED');
  const a = (await request(app).get('/api/admin/audit-logs?day=2026-01-01').set('Authorization', 'Bearer ' + adminToken).expect(200)).body;
  assert.deepEqual(a.items.map(i => i.action), ['OLD']);
  await request(app).get('/api/admin/audit-logs?day=2026-02-30').set('Authorization', 'Bearer ' + adminToken).expect(400);
  await request(app).get('/api/admin/audit-logs?day=not-a-day').set('Authorization', 'Bearer ' + adminToken).expect(400);
});

test('email masking', () => {
  assert.equal(maskEmail('jane@uni.edu'), 'j***@uni.edu');
  assert.equal(maskEmail('nonsense'), '***');
});
