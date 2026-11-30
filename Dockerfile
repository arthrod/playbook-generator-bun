FROM oven/bun:1.2-alpine

WORKDIR /app

COPY package.json bun.lock* bunfig.toml tsconfig.json ./
RUN bun install --frozen-lockfile --production

COPY backend ./backend
COPY frontend ./frontend
COPY shared ./shared
COPY src ./src
COPY playbooks ./playbooks
COPY fixtures ./fixtures

ENV PORT=8080
ENV LLM=openrouter
ENV OPENROUTER_MODEL=openrouter/free
ENV PLAYBOOK_DB_PATH=/tmp/playbook-demo.sqlite
ENV SQLITE_DB_PATH=/tmp/playbook-demo.sqlite

EXPOSE 8080

CMD ["bun", "run", "backend/server.bun.ts"]
