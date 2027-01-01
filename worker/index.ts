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
app.route("/api", library);
app.route("/api", model);
app.route("/api", agreement);
app.route("/api", processor);
app.route("/api", inspection);
export { ModelGateway } from "./model_gateway";
export default app;
