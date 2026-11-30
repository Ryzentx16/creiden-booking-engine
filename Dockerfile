FROM node:22-bookworm-slim

WORKDIR /app

# Install dependencies first so Docker can cache this layer.
# better-sqlite3 ships prebuilt binaries for linux x64 and arm64, so no compiler is needed.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src

ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/app/data/booking.db

EXPOSE 8080
CMD ["node", "src/server.js"]
