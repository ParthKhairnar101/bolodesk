FROM node:22-bookworm-slim

WORKDIR /app

# Install native build dependencies in case better-sqlite3 needs compilation on host architecture
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY . .

RUN npm run build && mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/app/data/bolodesk.db

EXPOSE 3000

CMD ["node", "server.ts"]
