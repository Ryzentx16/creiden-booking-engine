# Creiden Booking Engine (CS track)

A booking API for gym classes. Fixed-capacity classes, a first-come-first-served waitlist with automatic promotion,
double-tap protection with `Idempotency-Key`, and all-or-nothing updates. It never overbooks, even when hundreds of
requests fight for the last seat.

**Stack:** Node.js 22, Express, SQLite (through `better-sqlite3`), Docker.

## Run it

```bash
docker compose up --build
```

The API is at `http://localhost:8080`. Check it with `curl http://localhost:8080/health`.

Without Docker: `npm install` then `npm start` (Node 20 or newer).

## Design

```
src/
  server.js     starts the HTTP server on PORT (default 8080)
  app.js        Express routes, input checks, error handler
  bookings.js   booking, cancelling, waitlist promotion (all the important logic)
  db.js         SQLite schema and connection
  validate.js   small input-validation helpers
  errors.js     HttpError -> { "error": { "code", "message" } }
```

Four tables: `members`, `classes`, `bookings` and `idempotency_keys`.

- Every booking row has a `seq` number that only goes up. It records the order in which requests were accepted, so the
  waitlist is simply "waitlisted rows of this class, ordered by `seq`".
- **Waitlist positions are calculated, never stored.** A position is "how many waitlisted entries in this class came
  at or before me". So after a cancel or a skip, positions are still 1, 2, 3 … with no gaps or duplicates, and there is
  nothing to renumber.
- A booking's status is `booked`, `waitlisted`, `cancelled` or `skipped`. Nothing is ever deleted (except by
  `/admin/reset`), so `GET /bookings/{id}` always works.

## How race conditions are prevented

`better-sqlite3` is **synchronous**, and Node runs JavaScript on **one thread**. Every operation that changes data
(book, cancel and promote) is wrapped in a single `db.transaction(...)`. Once a transaction starts, it runs to the end
before Node can handle any other request.

So "count booked seats, then insert a booking" can never be interleaved with another request doing the same thing.
500 requests for the last seat are handled one after another, very quickly: the first gets the seat, and the rest see
a full class and join the waitlist in the order they arrived.

The same applies to the other rules:

- **Idempotency:** the key lookup, the booking insert and saving the response under the key all happen in the same
  transaction. A second request with the same key, even one sent at the same moment, waits its turn, finds the saved
  key, and gets the same body back with `200`.
- **All or nothing:** if anything throws halfway (validation, a constraint, a bug), SQLite rolls back the whole
  transaction. A cancel and its promotion are one transaction, so a seat can never be freed without being handed on.
- **Safety net:** a unique index on `(class_id, member_id)` for active rows means the database itself refuses a second
  active entry for the same member in the same class, and `capacity >= 1` is a `CHECK` constraint.

Promotion on cancel: when a **booked** seat is cancelled, walk the waitlist in order. A member whose membership has
expired is marked `skipped`, then we move on to the next one. The first active member gets `booked`, and that id is
returned as `promoted_booking_id` (or `null` if nobody is eligible). Cancelling a waitlist entry frees no seat, so
nobody is promoted.

## Edge cases and decisions

- **Error responses are not saved under an idempotency key.** If a booking fails (for example 403 because the
  membership expired), the client can renew and retry with the same key. Only successful bookings are replayed.
- **Same key, different body:** the original response is returned. The key identifies the action, so the first one wins.
- **A cancelled or skipped booking** cannot be cancelled again: `409 already_cancelled`.
- **Re-booking after cancelling** is allowed. Only an active (`booked` or `waitlisted`) entry blocks a new one.
- **Expired members on the waitlist** are only checked when a seat opens, as the spec says. They keep their place
  until then, which also means a member who renews in time doesn't lose it.
- **Membership is active** when `membership_expires_at` is later than the current time.
- **Validation:** required strings must be non-empty, timestamps must be ISO 8601, `capacity` must be an integer ≥ 1,
  malformed JSON returns `400 invalid_request`. Unknown routes return `404` in the same error shape.
- **Duplicate ids** for members and classes use `INSERT OR IGNORE`, so two concurrent creates of the same id give one
  `201` and one `409`.

## Tests

| What | How |
| --- | --- |
| Unit and API tests (rules, errors, waitlist, promotion, skip, idempotency, 200 parallel bookings, 50 parallel double-taps) | `npm test` |
| Stress test against the running server: 491 members race for the last seat, 100 identical double-taps, bookings and cancels mixed together, then every class is checked | `npm run race` (with the server running) |
| Manual walkthrough in Postman: 26 requests with built-in checks | Import `postman/creiden-booking-engine.postman_collection.json` and run the collection |
| Organisers' check script | `python3 check.py` from the starter pack |

## What I would improve with more time

- **Scaling past one process.** One Node process with SQLite handles thousands of bookings a second, but it can't run
  on several servers. For that I would move to PostgreSQL and lock the class row (`SELECT … FOR UPDATE`) inside each
  booking or cancel transaction. Idempotency keys would get a unique constraint, so concurrent duplicates conflict
  in the database.
- Expire idempotency keys after a day or so, so the table doesn't grow forever.
- Return `422` when a key is reused with a different body, instead of replaying the first response.
- Pagination for very long waitlists, request logging, and metrics.

## How I used AI tools

<!-- Fill this in honestly, in your own words. Example: -->
I used Claude (Anthropic) as a coding assistant. It helped me plan the design (choosing SQLite with synchronous
transactions over Postgres row locks), write the first version of the code, the tests and the Postman collection,
and draft this README. I reviewed every file, ran the tests and the Postman collection myself, and I can explain how
each part works.
