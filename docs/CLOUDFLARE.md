# Hosting the Playbook Demo on Cloudflare

This repository ships a complete, multi-workflow demo (Demo Hub, Playbook Builder, Process & Redline Pipeline, Counterparty Draft Review, My Playbooks Library, OpenRouter BYOK Settings, and Session-Exclusive Download Logs) ready to host on **Cloudflare Containers** or behind **Cloudflare Tunnel**.

## Option 1: Cloudflare Containers (`wrangler.jsonc` + `Dockerfile`)

1. Install Wrangler (`npm i -g wrangler`) and log in (`wrangler login`).
2. Optionally configure a fallback server OpenRouter key (visitors can also bring their own key in **Settings**):
   ```sh
   wrangler secret put OPENROUTER_API_KEY
   ```
3. Build and deploy:
   ```sh
   wrangler deploy
   ```

## Option 2: Cloudflare Tunnel (`cloudflared`)

For quick live demos from any Bun host:

```sh
PORT=8080 bun run start
cloudflared tunnel --url http://localhost:8080
```

## Security & Privacy Notes for Public Cloudflare Demos

- **BYOK OpenRouter Keys**: Users can enter their own `sk-or-v1-...` key in **Settings**. Keys are stored exclusively in browser `sessionStorage`, sent per request via `X-OpenRouter-Api-Key`, held in ephemeral server RAM only for the duration of an async review job, and never written to SQLite or disk.
- **Session-Exclusive Logs**: Every browser tab generates an isolated `sessionId` in `sessionStorage`. `GET /api/session/logs` returns only that session's server events, and **Download Logs** exports a redacted JSON bundle strictly for the active session.
- **Admin Library Guard**: Leave `ADMIN_TOKEN` unset on public demos so `/api/playbooks` stays locked and only the fictional Sample Mutual NDA (`/api/demo-playbook`) is publicly browsable.
