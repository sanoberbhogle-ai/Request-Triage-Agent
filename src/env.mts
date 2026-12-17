// Loads secrets from .env and settings from config.json.
// Secrets and settings stay separate: secrets are passwords, settings are what the PM changes.
//
// Both files are optional at import time, so `npm test` and `npm run demo` work on a fresh clone.
// Anything that really needs a secret calls secret(), which fails loudly if it is missing.

import { existsSync, readFileSync } from "node:fs";

const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const configFile = new URL("../config.json", import.meta.url);
const exampleFile = new URL("../config.example.json", import.meta.url);
// No config.json yet: fall back to the template (example IDs only). Fine for tests and the demo,
// but `npm start` refuses to run on it, so a fresh copy never points at made-up channels.
export const usingExampleConfig = !existsSync(configFile);
export const config = JSON.parse(readFileSync(usingExampleConfig ? exampleFile : configFile, "utf8"));

// For optional integrations (HubSpot): missing means "turned off", not an error.
export function optionalSecret(name: string): string | null {
  return process.env[name] || null;
}

export function secret(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Copy .env.example to .env and fill it in.`);
  return value;
}
