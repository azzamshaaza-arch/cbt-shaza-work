// Shaza: Service 3 tests (favorites). Command-level DynamoDB fake, like test/api.test.js.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { db, T } = require('../db');
const { sha256 } = require('../services/auth');
const { cairoParts, makeDowTime } = require('../services/schedule-rules');
const app = require('../app');

const originalSend = db.send;
const tables = new Map();
const keys = {
  [T.users]: ['email'], [T.sessions]: ['tokenHash'], [T.stops]: ['stopId'], [T.routes]: ['routeId'],
  [T.favorites]: ['userId', 'stopId'], [T.timetables]: ['timetableId'], [T.departures]: ['departureId'],
  [T.announcements]: ['announcementId']
};
const table = name => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
const key = (name, item) => JSON.stringify(keys[name].map(k => item[k]));
const save = (name, item) => table(name).set(key(name, item), structuredClone(item));
const conditional = () => { const e = new Error('condition'); e.name = 'ConditionalCheckFailedException'; throw e; };
const commands = [];

db.send = async command => {
  const p = command.input, name = command.constructor.name, t = table(p.TableName);
  commands.push({ name, table: p.TableName, input: p });
  const vals = p.ExpressionAttributeValues || {};
  if (name === 'GetCommand') return { Item: structuredClone(t.get(key(p.TableName, p.Key))) };
  if (name === 'PutCommand') {
    if (p.ConditionExpression?.startsWith('attribute_not_exists') && t.has(key(p.TableName, p.Item))) conditional();
    save(p.TableName, p.Item); return {};
  }
  if (name === 'DeleteCommand') {
    if (p.ConditionExpression?.startsWith('attribute_exists') && !t.has(key(p.TableName, p.Key))) conditional();
    t.delete(key(p.TableName, p.Key)); return {};
  }
  if (name === 'QueryCommand' && p.TableName === T.favorites) return { Items: [...t.values()].filter(x => x.userId === vals[':u']) };
  if (name === 'QueryCommand' && p.TableName === T.departures) {
    return { Items: [...t.values()].filter(x => x.stopId === vals[':s'] && x.dowTime >= vals[':from'] && x.dowTime <= vals[':to']) };
  }
  if (name === 'ScanCommand' && p.TableName === T.stops) {
    return { Items: [...t.values()].filter(x => x.status === 'active' && x.nameLower.includes(vals[':q'])) };
  }
  if (name === 'ScanCommand' && p.TableName === T.announcements) {
    return { Items: [...t.values()].filter(a => a.startsAt <= vals[':now'] && a.endsAt > vals[':now']) };
  }
  if (name === 'BatchGetCommand') {
    return { Responses: Object.fromEntries(Object.entries(p.RequestItems).map(([n, body]) =>
      [n, body.Keys.map(k => table(n).get(key(n, k))).filter(Boolean)])) };
  }
  throw new Error('Unexpected command ' + name + ' on ' + p.TableName);
};
after(() => { db.send = originalSend; });

const tokenA = 'a'.repeat(64), tokenB = 'b'.repeat(64);
const as = (r, token) => r.set('Authorization', 'Bearer ' + token);

beforeEach(() => {
  tables.clear(); commands.length = 0;
  for (const [id, token] of [['studentA', tokenA], ['studentB', tokenB]]) {
    save(T.users, { email: id + '@example.test', userId: id, name: id, role: 'student' });
    save(T.sessions, { tokenHash: sha256(token), email: id + '@example.test', userId: id, expiresAt: Math.floor(Date.now() / 1000) + 7200 });
  }
  save(T.stops, { stopId: 'ST-1', name: 'Main Gate', nameLower: 'main gate', lat: 30.1, lng: 31.6, status: 'active' });
  save(T.stops, { stopId: 'ST-2', name: 'Library', nameLower: 'library', lat: 30.2, lng: 31.7, status: 'active' });
  save(T.stops, { stopId: 'ST-OLD', name: 'Old Hall', nameLower: 'old hall', lat: 30.3, lng: 31.8, status: 'inactive' });
});

test('every favorites route needs a login (401 without a token)', async () => {
  await request(app).get('/api/favorites').expect(401);
  await request(app).post('/api/favorites').send({ stopId: 'ST-1' }).expect(401);
  await request(app).delete('/api/favorites/ST-1').expect(401);
  await request(app).get('/api/favorites/search?q=main').expect(401);
});

test('empty state, add 201, duplicate 409, list shows it', async () => {
  const empty = await as(request(app).get('/api/favorites'), tokenA).expect(200);
  assert.deepEqual(empty.body, { favorites: [], announcements: [] });
  const added = await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(201);
  assert.equal(added.body.name, 'Main Gate');
  const dup = await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(409);
  assert.equal(dup.body.error.code, 'ALREADY_FAVORITE');
  const list = await as(request(app).get('/api/favorites'), tokenA).expect(200);
  assert.equal(list.body.favorites.length, 1);
  assert.equal(list.body.favorites[0].stopId, 'ST-1');
  assert.deepEqual(list.body.favorites[0].departures, []); // no buses seeded -> "No more departures today"
});

test('input validation: bad id 400, unknown or inactive stop 404, extra fields 400, wrong content type 415', async () => {
  assert.equal((await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'a b c' }).expect(400)).body.error.code, 'INVALID_INPUT');
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: { $ne: null } }).expect(400);
  await as(request(app).post('/api/favorites'), tokenA).send({}).expect(400);
  assert.equal((await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-404' }).expect(404)).body.error.code, 'STOP_NOT_FOUND');
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-OLD' }).expect(404);
  // A userId in the body is refused, so nobody can save into someone else's list.
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1', userId: 'studentB' }).expect(400);
  await as(request(app).post('/api/favorites'), tokenA).set('Content-Type', 'text/plain').send('ST-1').expect(415);
  await as(request(app).delete('/api/favorites/a%20b'), tokenA).expect(400);
});

test('two-student ownership test (no IDOR)', async () => {
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(201);
  // B sees nothing of A's list
  assert.deepEqual((await as(request(app).get('/api/favorites'), tokenB).expect(200)).body.favorites, []);
  // B cannot delete A's favorite: for B it does not exist
  await as(request(app).delete('/api/favorites/ST-1'), tokenB).expect(404);
  // A still has it
  assert.equal((await as(request(app).get('/api/favorites'), tokenA).expect(200)).body.favorites.length, 1);
  // B can save the same stop independently
  await as(request(app).post('/api/favorites'), tokenB).send({ stopId: 'ST-1' }).expect(201);
  // Every favorites Query used the caller's own id as the partition key
  for (const c of commands.filter(c => c.table === T.favorites && c.name === 'QueryCommand')) {
    assert.ok(['studentA', 'studentB'].includes(c.input.ExpressionAttributeValues[':u']));
  }
});

test('remove 204, then 404, favorites persist across sessions', async () => {
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-2' }).expect(201);
  // new session for the same user (log out / log in) still sees it: data is in DynamoDB, not in the session
  const newToken = 'c'.repeat(64);
  save(T.sessions, { tokenHash: sha256(newToken), email: 'studentA@example.test', userId: 'studentA', expiresAt: Math.floor(Date.now() / 1000) + 7200 });
  assert.equal((await as(request(app).get('/api/favorites'), newToken).expect(200)).body.favorites[0].stopId, 'ST-2');
  await as(request(app).delete('/api/favorites/ST-2'), tokenA).expect(204);
  assert.equal((await as(request(app).delete('/api/favorites/ST-2'), tokenA).expect(404)).body.error.code, 'FAVORITE_NOT_FOUND');
});

test('limit of 20 favorites per user', async () => {
  for (let i = 0; i < 21; i++) save(T.stops, { stopId: 'S-' + i, name: 'Stop ' + i, nameLower: 'stop ' + i, lat: 30, lng: 31, status: 'active' });
  for (let i = 0; i < 20; i++) await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'S-' + i }).expect(201);
  assert.equal((await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'S-20' }).expect(400)).body.error.code, 'FAVORITES_LIMIT');
});

test('search marks saved stops; q is required', async () => {
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(201);
  const r = await as(request(app).get('/api/favorites/search?q=MAIN'), tokenA).expect(200);
  assert.deepEqual(r.body.map(s => [s.stopId, s.saved]), [['ST-1', true]]);
  const r2 = await as(request(app).get('/api/favorites/search?q=lib'), tokenA).expect(200);
  assert.deepEqual(r2.body.map(s => [s.stopId, s.saved]), [['ST-2', false]]);
  await as(request(app).get('/api/favorites/search?q='), tokenA).expect(400);
  await as(request(app).get('/api/favorites/search?q=' + 'x'.repeat(51)), tokenA).expect(400);
});

test('personalised departures and relevant announcements; stop removed later shows as unavailable', async () => {
  const now = new Date();
  const { date, dow } = cairoParts(now);
  save(T.routes, { routeId: 'RT-A', name: 'Route A', status: 'active' });
  save(T.timetables, { timetableId: 'TT-1', routeId: 'RT-A', kind: 'weekday', status: 'active', effectiveFrom: '2000-01-01', effectiveTo: '2999-12-31' });
  save(T.departures, { departureId: 'DP-1', timetableId: 'TT-1', routeId: 'RT-A', stopId: 'ST-1', time: '23:59', dayOfWeek: dow, dowTime: makeDowTime(dow, '23:59') });
  const in1h = new Date(now.getTime() + 3600e3).toISOString(), ago = new Date(now.getTime() - 3600e3).toISOString();
  save(T.announcements, { announcementId: 'AN-1', type: 'delay', message: 'Route A delayed 10 min', routeId: 'RT-A', startsAt: ago, endsAt: in1h });
  save(T.announcements, { announcementId: 'AN-2', type: 'delay', message: 'Other stop closed', stopId: 'ST-2', startsAt: ago, endsAt: in1h });
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(201);
  await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-2' }).expect(201);
  // Library is deactivated after it was saved
  save(T.stops, { stopId: 'ST-2', name: 'Library', nameLower: 'library', lat: 30.2, lng: 31.7, status: 'inactive' });

  const body = (await as(request(app).get('/api/favorites'), tokenA).expect(200)).body;
  const gate = body.favorites.find(f => f.stopId === 'ST-1'), lib = body.favorites.find(f => f.stopId === 'ST-2');
  if (cairoParts(new Date()).hhmm !== '23:59' && date === cairoParts(new Date()).date) {
    assert.equal(gate.departures.length, 1);
    assert.equal(gate.departures[0].routeName, 'Route A');
    assert.deepEqual(gate.announcements.map(a => a.announcementId), ['AN-1']);
  }
  assert.equal(lib.available, false);
  assert.deepEqual(lib.departures, []);
  assert.ok(!body.announcements.some(a => a.announcementId === 'AN-2')); // only for available saved stops
});

test('no secrets or tokens in favorites logs', async () => {
  const lines = []; const original = console.log; console.log = l => lines.push(String(l));
  try {
    await as(request(app).post('/api/favorites'), tokenA).send({ stopId: 'ST-1' }).expect(201);
    await as(request(app).delete('/api/favorites/ST-1'), tokenA).expect(204);
  } finally { console.log = original; }
  assert.ok(lines.some(l => l.includes('FAVORITE_ADDED')) && lines.some(l => l.includes('FAVORITE_REMOVED')));
  assert.ok(!lines.some(l => l.includes(tokenA) || /authorization|password/i.test(l)));
});
