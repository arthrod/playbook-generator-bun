import appFetch from "./index.http.tsx";

const port = Number(process.env.PORT || 3000);

const server = Bun.serve({
  port,
  fetch: appFetch,
});

console.log(`playbook-generator listening on http://localhost:${server.port}`);
