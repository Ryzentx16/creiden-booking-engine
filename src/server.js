const app = require('./app');
const { db } = require('./db');

const port = Number(process.env.PORT) || 8080;
const server = app.listen(port, '0.0.0.0', () => console.log(`Booking engine listening on port ${port}`));

// Shut down cleanly when Docker stops the container (otherwise `docker compose down` waits 10 seconds).
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
