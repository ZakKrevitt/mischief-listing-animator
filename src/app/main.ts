/** Starts the web app: npm run dev, then open the printed address. */
import { existsSync } from "node:fs";
import { createApp } from "./server.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const port = Number(process.env.PORT ?? 5175);
const { server } = createApp();
server.listen(port, "127.0.0.1", () => {
  console.log(`mischief-listing-animator: http://localhost:${port}`);
  if (!process.env.OPENROUTER_API_KEY) {
    console.log("No OPENROUTER_API_KEY yet: you can add photos and set their framing, but not animate. Add it to .env and restart.");
  }
});
