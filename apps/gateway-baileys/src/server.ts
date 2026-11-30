import * as http from "node:http";
import { Gateway } from "./gateway";

export function createServer(gateway: Gateway): http.Server {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    res.setHeader("content-type", "application/json");

    if (req.method === "GET" && pathname === "/health") {
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "GET" && pathname === "/api/gateway/qr") {
      res.statusCode = 200;
      res.end(JSON.stringify({ qr: gateway.qr }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
  });
}
