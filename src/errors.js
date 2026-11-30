// Every error the API returns has the same shape: { error: { code, message } }.
// Handlers throw an HttpError and the error middleware in app.js turns it into a response.
// Throwing inside a db.transaction() also rolls the transaction back, which is how we get "all or nothing".
class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const invalid = (message) => new HttpError(400, 'invalid_request', message);

module.exports = { HttpError, invalid };
