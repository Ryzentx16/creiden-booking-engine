// Booking, cancelling and waitlist promotion.
//
// HOW RACE CONDITIONS ARE PREVENTED
// better-sqlite3 is synchronous and Node runs our JavaScript on a single thread.
// Each function below wraps all of its reads and writes in db.transaction(...).
// Once a transaction starts, no other request can run until it has committed,
// so "count the booked seats, then insert" can never be interleaved with another request.
// If anything throws midway, SQLite rolls the whole transaction back (all or nothing).

const crypto = require('crypto');
const { db } = require('./db');
const { HttpError } = require('./errors');

const isActive = (member) => Date.parse(member.membership_expires_at) > Date.now();

const q = {
  getKey: db.prepare('SELECT response_body FROM idempotency_keys WHERE key = ?'),
  saveKey: db.prepare('INSERT INTO idempotency_keys (key, response_body) VALUES (?, ?)'),
  getClass: db.prepare('SELECT * FROM classes WHERE id = ?'),
  getMember: db.prepare('SELECT * FROM members WHERE id = ?'),
  activeEntry: db.prepare(
    "SELECT 1 FROM bookings WHERE class_id = ? AND member_id = ? AND status IN ('booked', 'waitlisted')"
  ),
  bookedCount: db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE class_id = ? AND status = 'booked'"),
  insertBooking: db.prepare(
    'INSERT INTO bookings (booking_id, class_id, member_id, status) VALUES (?, ?, ?, ?)'
  ),
  getBooking: db.prepare('SELECT * FROM bookings WHERE booking_id = ?'),
  setStatus: db.prepare('UPDATE bookings SET status = ? WHERE booking_id = ?'),
  // Position = how many waitlisted entries in the class were accepted at or before this one.
  // It is computed, never stored, so positions are always 1, 2, 3 ... with no gaps.
  waitlistPosition: db.prepare(
    "SELECT COUNT(*) AS n FROM bookings WHERE class_id = ? AND status = 'waitlisted' AND seq <= ?"
  ),
  waitlist: db.prepare(
    "SELECT booking_id, member_id FROM bookings WHERE class_id = ? AND status = 'waitlisted' ORDER BY seq"
  ),
  bookedMembers: db.prepare(
    "SELECT member_id FROM bookings WHERE class_id = ? AND status = 'booked' ORDER BY seq"
  ),
};

function positionOf(booking) {
  if (booking.status !== 'waitlisted') return null;
  return q.waitlistPosition.get(booking.class_id, booking.seq).n;
}

// POST /classes/:classId/bookings
// Returns { status, body } so the route can send 201 for a new booking and 200 for a repeated key.
const createBooking = db.transaction((idempotencyKey, classId, memberId) => {
  // 1. Double tap: this key was already handled, so return exactly what we returned the first time.
  const saved = q.getKey.get(idempotencyKey);
  if (saved) return { status: 200, body: JSON.parse(saved.response_body) };

  // 2. Checks. Errors are not saved under the key, so the client can fix the problem and retry.
  const cls = q.getClass.get(classId);
  if (!cls) throw new HttpError(404, 'class_not_found', `Class ${classId} does not exist`);
  const member = q.getMember.get(memberId);
  if (!member) throw new HttpError(404, 'member_not_found', `Member ${memberId} does not exist`);
  if (!isActive(member)) throw new HttpError(403, 'membership_inactive', 'Membership has expired');
  if (q.activeEntry.get(classId, memberId)) {
    throw new HttpError(409, 'already_booked', 'Member already has a booking or waitlist entry in this class');
  }

  // 3. Take a seat if one is free, otherwise join the end of the waitlist.
  const status = q.bookedCount.get(classId).n < cls.capacity ? 'booked' : 'waitlisted';
  const bookingId = crypto.randomUUID();
  q.insertBooking.run(bookingId, classId, memberId, status);

  const body = { booking_id: bookingId, class_id: classId, member_id: memberId, status };
  if (status === 'waitlisted') body.waitlist_position = positionOf(q.getBooking.get(bookingId));

  // 4. Remember the response under this key, in the same transaction as the booking itself.
  q.saveKey.run(idempotencyKey, JSON.stringify(body));
  return { status: 201, body };
});

// Give a freed seat to the first eligible waitlisted member.
// Members whose membership has expired are marked 'skipped' and we move on to the next one.
function promoteNext(classId) {
  for (const entry of q.waitlist.all(classId)) {
    const member = q.getMember.get(entry.member_id);
    if (isActive(member)) {
      q.setStatus.run('booked', entry.booking_id);
      return entry.booking_id;
    }
    q.setStatus.run('skipped', entry.booking_id);
  }
  return null;
}

// DELETE /bookings/:bookingId
const cancelBooking = db.transaction((bookingId) => {
  const booking = q.getBooking.get(bookingId);
  if (!booking) throw new HttpError(404, 'booking_not_found', `Booking ${bookingId} does not exist`);
  if (booking.status === 'cancelled' || booking.status === 'skipped') {
    throw new HttpError(409, 'already_cancelled', 'Booking is no longer active');
  }

  q.setStatus.run('cancelled', bookingId);

  // Only a booked seat frees a spot. Cancelling a waitlist entry just removes it from the line.
  const promoted = booking.status === 'booked' ? promoteNext(booking.class_id) : null;
  return { booking_id: bookingId, status: 'cancelled', promoted_booking_id: promoted };
});

function getBooking(bookingId) {
  const booking = q.getBooking.get(bookingId);
  if (!booking) throw new HttpError(404, 'booking_not_found', `Booking ${bookingId} does not exist`);
  return {
    booking_id: booking.booking_id,
    class_id: booking.class_id,
    member_id: booking.member_id,
    status: booking.status,
    waitlist_position: positionOf(booking),
  };
}

// Read class + bookings in one transaction so the snapshot is consistent.
const getClassView = db.transaction((classId) => {
  const cls = q.getClass.get(classId);
  if (!cls) throw new HttpError(404, 'class_not_found', `Class ${classId} does not exist`);
  const booked = q.bookedMembers.all(classId).map((r) => r.member_id);
  return {
    id: cls.id,
    name: cls.name,
    capacity: cls.capacity,
    booked_count: booked.length,
    booked_member_ids: booked,
    waitlist: q.waitlist.all(classId).map((r, i) => ({
      booking_id: r.booking_id,
      member_id: r.member_id,
      position: i + 1,
    })),
  };
});

module.exports = { createBooking, cancelBooking, getBooking, getClassView };
