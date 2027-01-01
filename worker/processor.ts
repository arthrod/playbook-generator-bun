import { Hono } from "hono";
import { demoFixtures } from "../shared/demo_fixtures";
import { getCatalogPlaybookById, getCatalogPlaybooks } from "../playbooks/catalog";

export const processor = new Hono<{Bindings:{ASSETS:{fetch(request:Request):Promise<Response>}}}>();
processor.get("/processing/playbooks", c => c.json(getCatalogPlaybooks()));
processor.get("/processing/playbooks/:id", c => {
  const book = getCatalogPlaybookById(c.req.param("id"));
  return book ? c.json(book) : c.json({error:"Playbook not found."},404);
});
processor.get("/demo/fixtures/:name", c => {
  const name = demoFixtures.find(file => file === c.req.param("name"));
  if (!name) return c.json({error:"Unknown agreement."},404);
  return c.env.ASSETS.fetch(new Request(new URL(`/fixtures/${name}`, c.req.url)));
});
