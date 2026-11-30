const express = require('express');
const { db, resetAll } = require('./db');
const { HttpError, invalid } = require('./errors');
const v = require('./validate');
const bookings = require('./bookings');

const app = express();
app.use(express.json());

const memberView = (m) => ({ id: m.id, name: m.name, membership_expires_at: m.membership_expires_at });
const classView = (c) => ({ id: c.id, name: c.name, capacity: c.capacity, starts_at: c.starts_at });

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

app.post('/admin/reset', (req, res) => {
  resetAll();
  res.status(204).end();
});

// ---------- Members ----------

app.post('/members', (req, res) => {
  const body = v.requireObject(req.body);
  const member = {
    id: v.requireString(body, 'id'),
    name: v.requireString(body, 'name'),
    membership_expires_at: v.requireTimestamp(body, 'membership_expires_at'),
  };
  // INSERT OR IGNORE: if the id already exists nothing is inserted (changes === 0), even under concurrency.
  const result = db
    .prepare('INSERT OR IGNORE INTO members (id, name, membership_expires_at) VALUES (?, ?, ?)')
    .run(member.id, member.name, member.membership_expires_at);
  if (result.changes === 0) throw new HttpError(409, 'member_exists', `Member ${member.id} already exists`);
  res.status(201).json(member);
});

app.patch('/members/:id', (req, res) => {
  const body = v.requireObject(req.body);
  const expires = v.requireTimestamp(body, 'membership_expires_at');
  const result = db.prepare('UPDATE members SET membership_expires_at = ? WHERE id = ?').run(expires, req.params.id);
  if (result.changes === 0) throw new HttpError(404, 'member_not_found', `Member ${req.params.id} does not exist`);
  res.status(200).json(memberView(db.prepare('SELECT * FROM members WHERE id = ?').get(req.params.id)));
});

// ---------- Classes ----------

app.post('/classes', (req, res) => {
  const body = v.requireObject(req.body);
  const cls = {
    id: v.requireString(body, 'id'),
    name: v.requireString(body, 'name'),
    capacity: v.requireCapacity(body),
    starts_at: v.requireTimestamp(body, 'starts_at'),
  };
  const result = db
    .prepare('INSERT OR IGNORE INTO classes (id, name, capacity, starts_at) VALUES (?, ?, ?, ?)')
    .run(cls.id, cls.name, cls.capacity, cls.starts_at);
  if (result.changes === 0) throw new HttpError(409, 'class_exists', `Class ${cls.id} already exists`);
  res.status(201).json(classView(cls));
});

app.get('/classes/:id', (req, res) => {
  res.status(200).json(bookings.getClassView(req.params.id));
});

// ---------- Bookings ----------

app.post('/classes/:classId/bookings', (req, res) => {
  const key = req.get('Idempotency-Key');
  if (!key || key.trim() === '') throw invalid('Idempotency-Key header is required');
  const body = v.requireObject(req.body);
  const memberId = v.requireString(body, 'member_id');

  const result = bookings.createBooking(key, req.params.classId, memberId);
  res.status(result.status).json(result.body);
});

app.delete('/bookings/:id', (req, res) => {
  res.status(200).json(bookings.cancelBooking(req.params.id));
});

app.get('/bookings/:id', (req, res) => {
  res.status(200).json(bookings.getBooking(req.params.id));
});

// ---------- Fallbacks ----------

app.use((req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` } });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  // Malformed JSON from express.json()
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'invalid_request', message: 'Body is not valid JSON' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong' } });
});

module.exports = app;
