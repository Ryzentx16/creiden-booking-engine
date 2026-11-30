// Stress test against a running server (the Docker container or `npm start`).
//   node tests/race.js                 -> uses http://localhost:8080
//   BASE_URL=http://host:port node tests/race.js
//
// It resets the data, then fires these all at the same moment:
//   - 500 different members trying to book the LAST seat of a class
//   - 100 copies of one request with the same Idempotency-Key
//   - a mix of bookings and cancellations on a small class
// Then it checks that every class still adds up.

const BASE = process.env.BASE_URL || 'http://localhost:8080';
const FUTURE = '2099-01-01T00:00:00Z';
let failures = 0;

async function call(method, path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const book = (classId, memberId, key) =>
  call('POST', `/classes/${classId}/bookings`, { member_id: memberId }, { 'Idempotency-Key': key });

function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failures++;
}

async function checkClassAddsUp(classId) {
  const c = (await call('GET', `/classes/${classId}`)).body;
  check(`${classId}: booked_count <= capacity`, c.booked_count <= c.capacity, `${c.booked_count}/${c.capacity}`);
  check(`${classId}: booked_count matches booked_member_ids`, c.booked_count === c.booked_member_ids.length);
  check(`${classId}: no member twice`, new Set([...c.booked_member_ids, ...c.waitlist.map((w) => w.member_id)]).size ===
    c.booked_member_ids.length + c.waitlist.length);
  check(`${classId}: waitlist positions are 1..n`, c.waitlist.every((w, i) => w.position === i + 1));
  check(`${classId}: no free seat while people wait`, c.waitlist.length === 0 || c.booked_count === c.capacity);
  return c;
}

async function main() {
  await call('POST', '/admin/reset');

  // Setup: 500 members, a class of 10 that already has 9 booked.
  const members = Array.from({ length: 500 }, (_, i) => `racer-${i}`);
  await Promise.all(members.map((id) => call('POST', '/members', { id, name: id, membership_expires_at: FUTURE })));
  await call('POST', '/classes', { id: 'last-spot', name: 'Last spot', capacity: 10, starts_at: FUTURE });
  for (let i = 0; i < 9; i++) await book('last-spot', members[i], `setup-${i}`);

  // 1. 491 remaining members race for the one free seat.
  const racers = members.slice(9);
  const t0 = Date.now();
  const results = await Promise.all(racers.map((id) => book('last-spot', id, `race-${id}`)));
  const won = results.filter((r) => r.body.status === 'booked').length;
  check('exactly one racer got the last seat', won === 1, `${won} winners, ${Date.now() - t0} ms for ${racers.length} requests`);
  check('everyone else was waitlisted', results.filter((r) => r.body.status === 'waitlisted').length === racers.length - 1);
  await checkClassAddsUp('last-spot');

  // 2. Same Idempotency-Key, 100 times at once.
  await call('POST', '/classes', { id: 'double-tap', name: 'Double tap', capacity: 5, starts_at: FUTURE });
  const taps = await Promise.all(Array.from({ length: 100 }, () => book('double-tap', members[0], 'same-key')));
  check('same key: one 201, rest 200', taps.filter((r) => r.status === 201).length === 1 &&
    taps.filter((r) => r.status === 200).length === 99);
  check('same key: identical bodies', new Set(taps.map((r) => JSON.stringify(r.body))).size === 1);
  const dt = await checkClassAddsUp('double-tap');
  check('same key: one booking created', dt.booked_count === 1);

  // 3. Bookings and cancellations at the same time.
  await call('POST', '/classes', { id: 'churn', name: 'Churn', capacity: 3, starts_at: FUTURE });
  const first = await Promise.all(members.slice(0, 50).map((id) => book('churn', id, `churn-${id}`)));
  const toCancel = first.slice(0, 25).map((r) => r.body.booking_id);
  await Promise.all([
    ...toCancel.map((id) => call('DELETE', `/bookings/${id}`)),
    ...members.slice(50, 100).map((id) => book('churn', id, `churn-${id}`)),
    ...toCancel.map((id) => call('DELETE', `/bookings/${id}`)), // cancel twice: second must be 409
  ]);
  const churn = await checkClassAddsUp('churn');
  check('churn: class is full and 72 are waiting', churn.booked_count === 3 && churn.waitlist.length === 72,
    `${churn.booked_count} booked, ${churn.waitlist.length} waiting`);

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Could not run the race test. Is the server running at', BASE, '?\n', err.message);
  process.exit(1);
});
