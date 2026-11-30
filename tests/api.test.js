// Run with: npm test
// Starts the app on a random port with an in-memory database and checks the spec's rules.
process.env.DB_PATH = ':memory:';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');

let server;
let base;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => call('POST', '/admin/reset'));

const FUTURE = '2099-01-01T00:00:00Z';
const PAST = '2000-01-01T00:00:00Z';
let keyCounter = 0;

async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const member = (id, expires = FUTURE) => call('POST', '/members', { id, name: id, membership_expires_at: expires });
const klass = (id, capacity) => call('POST', '/classes', { id, name: id, capacity, starts_at: FUTURE });
const book = (classId, memberId, key = `k${++keyCounter}`) =>
  call('POST', `/classes/${classId}/bookings`, { member_id: memberId }, { 'Idempotency-Key': key });

test('health', async () => {
  assert.deepEqual(await call('GET', '/health'), { status: 200, body: { status: 'ok' } });
});

test('members and classes: create, duplicates, validation', async () => {
  assert.equal((await member('m1')).status, 201);
  assert.equal((await member('m1')).body.error.code, 'member_exists');
  assert.equal((await call('POST', '/members', { id: 'x' })).status, 400);
  assert.equal((await call('PATCH', '/members/nope', { membership_expires_at: FUTURE })).status, 404);
  assert.equal((await call('PATCH', '/members/m1', { membership_expires_at: PAST })).body.membership_expires_at, PAST);

  assert.equal((await klass('c1', 2)).status, 201);
  assert.equal((await klass('c1', 2)).body.error.code, 'class_exists');
  assert.equal((await klass('c2', 0)).status, 400);
  assert.equal((await klass('c3', 1.5)).status, 400);
});

test('malformed JSON is a 400', async () => {
  const res = await fetch(base + '/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'invalid_request');
});

test('booking errors', async () => {
  await member('m1');
  await member('old', PAST);
  await klass('c1', 1);
  assert.equal((await call('POST', '/classes/c1/bookings', { member_id: 'm1' })).status, 400); // no key
  assert.equal((await book('c1', 'm1')).status, 201);
  assert.equal((await book('c1', 'm1')).body.error.code, 'already_booked');
  assert.equal((await book('nope', 'm1')).body.error.code, 'class_not_found');
  assert.equal((await book('c1', 'nope')).body.error.code, 'member_not_found');
  assert.equal((await book('c1', 'old')).body.error.code, 'membership_inactive');
});

test('full class goes to waitlist, positions have no gaps', async () => {
  for (const id of ['a', 'b', 'c', 'd']) await member(id);
  await klass('c1', 1);
  assert.equal((await book('c1', 'a')).body.status, 'booked');
  const b = (await book('c1', 'b')).body;
  const c = (await book('c1', 'c')).body;
  const d = (await book('c1', 'd')).body;
  assert.equal(b.status, 'waitlisted');
  assert.deepEqual([b.waitlist_position, c.waitlist_position, d.waitlist_position], [1, 2, 3]);

  // Cancel the middle waitlist entry: no promotion, d moves up to 2.
  const cancelled = (await call('DELETE', `/bookings/${c.booking_id}`)).body;
  assert.equal(cancelled.promoted_booking_id, null);
  const view = (await call('GET', '/classes/c1')).body;
  assert.deepEqual(view.waitlist.map((w) => [w.member_id, w.position]), [['b', 1], ['d', 2]]);
  assert.equal((await call('GET', `/bookings/${d.booking_id}`)).body.waitlist_position, 2);
});

test('cancel promotes the first eligible member and skips expired ones', async () => {
  for (const id of ['a', 'b', 'c']) await member(id);
  await klass('c1', 1);
  const a = (await book('c1', 'a')).body;
  const b = (await book('c1', 'b')).body;
  const c = (await book('c1', 'c')).body;
  await call('PATCH', '/members/b', { membership_expires_at: PAST }); // b expires while waiting

  const res = await call('DELETE', `/bookings/${a.booking_id}`);
  assert.deepEqual(res.body, { booking_id: a.booking_id, status: 'cancelled', promoted_booking_id: c.booking_id });
  assert.equal((await call('GET', `/bookings/${b.booking_id}`)).body.status, 'skipped');
  const view = (await call('GET', '/classes/c1')).body;
  assert.deepEqual(view.booked_member_ids, ['c']);
  assert.equal(view.booked_count, 1);
  assert.deepEqual(view.waitlist, []);

  assert.equal((await call('DELETE', `/bookings/${a.booking_id}`)).body.error.code, 'already_cancelled');
  assert.equal((await call('DELETE', '/bookings/nope')).status, 404);
});

test('a member can book again after cancelling', async () => {
  await member('a');
  await klass('c1', 1);
  const first = (await book('c1', 'a')).body;
  await call('DELETE', `/bookings/${first.booking_id}`);
  assert.equal((await book('c1', 'a')).status, 201);
});

test('same idempotency key returns 200 with the same body and creates nothing', async () => {
  await member('a');
  await klass('c1', 5);
  const first = await book('c1', 'a', 'same');
  const again = await book('c1', 'a', 'same');
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, first.body);
  assert.equal((await call('GET', '/classes/c1')).body.booked_count, 1);
});

test('concurrent: 200 members race for 3 seats, never overbooked', async () => {
  await klass('c1', 3);
  const ids = Array.from({ length: 200 }, (_, i) => `m${i}`);
  for (const id of ids) await member(id);
  const results = await Promise.all(ids.map((id) => book('c1', id)));
  assert.equal(results.filter((r) => r.body.status === 'booked').length, 3);
  const view = (await call('GET', '/classes/c1')).body;
  assert.equal(view.booked_count, 3);
  assert.equal(view.waitlist.length, 197);
  assert.deepEqual(view.waitlist.map((w) => w.position), Array.from({ length: 197 }, (_, i) => i + 1));
});

test('concurrent: same key sent 50 times at once creates one booking', async () => {
  await member('a');
  await klass('c1', 5);
  const results = await Promise.all(Array.from({ length: 50 }, () => book('c1', 'a', 'tap')));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 200).length, 49);
  assert.equal(new Set(results.map((r) => r.body.booking_id)).size, 1);
});
