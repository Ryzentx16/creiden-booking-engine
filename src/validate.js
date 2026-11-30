const { invalid } = require('./errors');

function requireObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('Request body must be a JSON object');
  }
  return body;
}

function requireString(body, field) {
  const value = body[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(`"${field}" must be a non-empty string`);
  }
  return value;
}

// Accepts ISO 8601 date-times such as 2026-12-01T10:00:00Z or 2026-12-01T10:00:00.000+02:00.
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

function requireTimestamp(body, field) {
  const value = body[field];
  if (typeof value !== 'string' || !ISO_DATETIME.test(value) || Number.isNaN(Date.parse(value))) {
    throw invalid(`"${field}" must be an ISO 8601 date-time`);
  }
  return value;
}

function requireCapacity(body) {
  const value = body.capacity;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid('"capacity" must be an integer of 1 or more');
  }
  return value;
}

module.exports = { requireObject, requireString, requireTimestamp, requireCapacity };
