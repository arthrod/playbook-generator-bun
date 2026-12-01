# Hosting the Playbook Demo on Cloudflare

This repository ships a complete, multi-workflow demo (Demo Hub, Playbook Builder, Process & Redline Pipeline, Counterparty Draft Review, My Playbooks Library, OpenRouter BYOK Settings, and Session-Exclusive Download Logs) ready to host on **Cloudflare** directly or behind **Cloudflare Tunnel**.

## Option 1: Cloudflare Workers (`wrangler.jsonc` + `cloudflare/worker.ts` + `Dockerfile`)

`cloudflare/worker.ts` is the Worker entry. It forwards every request to one
Durable Object, which starts the Bun server image
built from `Dockerfile` and proxies to it on port 8080. One named instance
serves all traffic because review jobs, BYOK runtime contexts and session logs
live in that server.

1. Install Wrangler (`npm i -g wrangler`), log in (`wrangler login`), and have
   Docker running: `wrangler deploy` builds the image locally.
2. Optionally set a fallback server OpenRouter key and an admin token
   (visitors can also bring their own key in **Settings**):
   ```sh
   wrangler secret put OPENROUTER_API_KEY
   wrangler secret put ADMIN_TOKEN
   ```
   Worker secrets are not visible to the Bun server, so the Worker passes
   them to it explicitly when it starts it.
3. Build and deploy:
   ```sh
   wrangler deploy
   ```

**Logs are on.** `wrangler.jsonc` sets `observability.enabled` with invocation
logs, so the Worker, the Durable Object and the Bun server's stdout/stderr are
kept in Workers Logs for seven days. Read them in the Cloudflare dashboard
under the Worker's **Observability** tab, or follow them live:

```sh
wrangler tail playbook-generator-demo
```

**Storage is disposable on this deployment.** The server's disk does
not survive a restart: reviews, jobs and saved playbooks are lost when the
server is replaced or stops after 15 minutes without traffic. Treat this
deployment as a demo. For durable reviews, run the Docker image with a volume:

```sh
docker build -t playbook-demo .
docker run -p 8080:8080 -v playbook-data:/data playbook-demo
```

The image keeps its SQLite file in `/data`; without a mounted volume it lasts
only as long as the running instance.

## Option 2: Cloudflare Tunnel (`cloudflared`)

For quick live demos from any Bun host:

```sh
PORT=8080 TRUST_PROXY=cloudflare bun run start
cloudflared tunnel --url http://localhost:8080
```

## Security & Privacy Notes for Public Cloudflare Demos

- **BYOK OpenRouter Keys**: Users can enter their own `sk-or-v1-...` key in **Settings**. Keys are stored exclusively in browser `sessionStorage`, sent via `X-OpenRouter-Api-Key` only on requests that call the model (extract, elicit, counter review, help, review upload, connection test), held in server RAM only until the review finishes or fails for the last time (retries reuse it; an unused context expires after 2 hours), and never written to SQLite or disk.
- **Session-Exclusive Logs**: Every browser tab generates an isolated `sessionId` in `sessionStorage`. Server events are stored under that ID *and* the visitor's HttpOnly `pg_sid` cookie, so `GET`/`DELETE /api/session/logs` only reach logs recorded by the same browser; knowing a session ID (it appears in exported bundles) is not enough. **Download Logs** exports a redacted JSON bundle for the active session.
- **Client IPs for rate limits**: forwarding headers are trusted only when `TRUST_PROXY` names the proxy that sets them. The Worker sets `TRUST_PROXY=cloudflare` (uses `cf-connecting-ip`); behind Cloudflare Tunnel set it yourself (`TRUST_PROXY=cloudflare bun run start`); behind another reverse proxy that appends `X-Forwarded-For`, use `TRUST_PROXY=xff`. Without it the TCP peer address is used, so spoofed headers cannot reset a visitor's upload quota. Visitor uploads are capped at 8 per IP and 40 in total per 10 minutes; admin uploads are exempt.
- **Admin Library Guard**: Leave `ADMIN_TOKEN` unset on public demos so `/api/playbooks` stays locked and only the fictional Sample Mutual NDA (`/api/demo-playbook`) is publicly browsable.
