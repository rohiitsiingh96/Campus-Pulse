import type { Request, Response } from "express";
import { createServerApp } from "../server.js";

export default async function handler(req: Request, res: Response) {
  const app = await createServerApp();
  if (req.url?.startsWith("/api/uploads/")) {
    req.url = req.url.slice("/api".length);
  }
  return app(req, res);
}
