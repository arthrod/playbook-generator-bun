FROM oven/bun:1.4.5-alpine

WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.json ./
RUN bun install --frozen-lockfile --production --ignore-scripts

COPY backend ./backend
COPY frontend ./frontend
COPY shared ./shared
COPY src ./src
COPY playbooks ./playbooks
COPY fixtures ./fixtures

ENV PORT=8080
ENV LLM=openrouter
ENV OPENROUTER_MODEL=openrouter/free
# Reviews, jobs and playbooks live in one SQLite file under /data. Mount a
# volume there (docker run -v playbook-data:/data ...) to keep them across
# container replacement; without one they last only as long as the container.
ENV PLAYBOOK_DB_PATH=/data/playbook-demo.sqlite
ENV SQLITE_DB_PATH=/data/playbook-demo.sqlite
RUN mkdir -p /data && chown bun:bun /data
VOLUME ["/data"]

EXPOSE 8080

# Run unprivileged; /data is owned by the bun user.
USER bun

CMD ["bun", "run", "backend/server.bun.ts"]
