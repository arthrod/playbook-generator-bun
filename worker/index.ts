import { processor } from "./processor";
import { agreement } from "./agreement";
import { inspection } from "./inspection";
import { model } from "./model";
import { Hono } from "hono";
import { library } from "./library";

const app = new Hono();
app.use("/api/*", async (c, next) => {
  if (c.req.method === "POST" && c.req.header("content-type") && c.req.header("content-type")!.split(";")[0]!.trim().toLowerCase() !== "application/json") {
    return c.json({error: "Document uploads are disabled in this demo."}, 415);
  }
  await next();
});
// Anything a route did not handle leaves as `{ error }` JSON. The detail goes
// to Workers Logs (observability is on in wrangler.jsonc), not to the browser.
app.onError((err, c) => {
  console.error("[api] unhandled error", c.req.method, new URL(c.req.url).pathname, err instanceof Error ? err.message : String(err));
  return c.json({ error: "The server could not complete this request. Try again in a moment." }, 500);
});
app.route("/api", library);
app.route("/api", model);
app.route("/api", agreement);
app.route("/api", processor);
app.route("/api", inspection);
export default app;
