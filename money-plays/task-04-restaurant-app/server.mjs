// TASK-04 restaurant app. Run: node server.mjs [--config restaurant.json] [--port 8094] [--data ./logs/task-04-build/data/store.json]
// Defaults are $0 and offline: STORE=mock (JSON file), PAYMENTS=pickup (pay at the counter). PAYMENTS=mock shows a fake card page for demos. See README.md for Stripe test mode and Airtable.
import http from "node:http";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./src/config.mjs";
import { makeStore } from "./src/store.mjs";
import { makePayments } from "./src/payments.mjs";
import { createApp } from "./src/app.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : def; };

const cfgPath = resolve(arg("config", process.env.RESTAURANT_CONFIG || join(here, "restaurant.example.json")));
const port = Number(arg("port", process.env.PORT || 8094));
const host = arg("host", process.env.HOST || "127.0.0.1");
const dataFile = resolve(arg("data", process.env.DATA_FILE || join(here, "logs", "task-04-build", "data", "store.json")));
const baseUrl = (process.env.PUBLIC_BASE_URL || `http://${host}:${port}`).replace(/\/$/, "");

let cfg;
try { cfg = loadConfig(cfgPath); } catch (e) { console.error(e.message); process.exit(1); }
let store, payments;
try { store = makeStore(process.env, dataFile); payments = makePayments(process.env); } catch (e) { console.error(`[task-04] ${e.message}`); process.exit(1); }

http.createServer(createApp(cfg, { store, payments, baseUrl })).listen(port, host, () => {
  console.log(`[task-04] ${cfg.name} on ${baseUrl}  store=${store.kind}${store.kind === "mock" ? ` (${dataFile})` : ""}  payments=${payments.kind}${payments.kind === "stripe" ? " (test mode)" : ""}  demo=${cfg.demo?.enabled !== false}`);
});
