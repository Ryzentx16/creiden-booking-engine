const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'booking.db');
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS members (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    membership_expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS classes (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    capacity  INTEGER NOT NULL CHECK (capacity >= 1),
    starts_at TEXT NOT NULL
  );

  -- seq is an ever-increasing number. It records the order in which we accepted requests,
  -- so "first come, first served" on the waitlist is simply ORDER BY seq.
  CREATE TABLE IF NOT EXISTS bookings (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id TEXT NOT NULL UNIQUE,
    class_id   TEXT NOT NULL REFERENCES classes(id),
    member_id  TEXT NOT NULL REFERENCES members(id),
    status     TEXT NOT NULL CHECK (status IN ('booked', 'waitlisted', 'cancelled', 'skipped'))
  );
  CREATE INDEX IF NOT EXISTS bookings_by_class ON bookings (class_id, status, seq);

  -- Safety net: the database itself refuses a second active entry for the same member in the same class.
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_entry_per_member
    ON bookings (class_id, member_id) WHERE status IN ('booked', 'waitlisted');

  -- The saved response for every Idempotency-Key we have already handled.
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key           TEXT PRIMARY KEY,
    response_body TEXT NOT NULL
  );
`);

function resetAll() {
  db.exec(`
    DELETE FROM idempotency_keys;
    DELETE FROM bookings;
    DELETE FROM classes;
    DELETE FROM members;
    DELETE FROM sqlite_sequence;
  `);
}

module.exports = { db, resetAll };
