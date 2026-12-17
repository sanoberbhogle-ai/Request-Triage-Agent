// Read-only connection test. Posts nothing, creates nothing, never prints a secret.
// Run: npx tsx scripts/check-connections.mts

import { readFileSync } from "node:fs";

process.loadEnvFile(new URL("../.env", import.meta.url));
const config = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));
const env = (name: string) => process.env[name] ?? "";

function report(ok: boolean, label: string, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? ": " + detail : ""}`);
}

// ---------- Slack ----------
async function slack(method: string, token: string, params: Record<string, string> = {}) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return res.json();
}

console.log("Slack");
const me = await slack("auth.test", env("SLACK_BOT_TOKEN"));
report(me.ok, "Bot token works", me.ok ? `I am "${me.user}" in ${me.team}` : me.error);

const history = await slack("conversations.history", env("SLACK_BOT_TOKEN"), {
  channel: config.slack.request_channel_id,
  limit: "1",
});
const last = history.messages?.[0]?.text;
report(history.ok, `Can read ${config.slack.request_channel_name}`, history.ok ? `last message: "${last}"` : history.error);

// apps.connections.open only asks Slack for a Socket Mode address. It does not connect.
const socket = await slack("apps.connections.open", env("SLACK_APP_TOKEN"));
report(socket.ok, "Socket Mode token works", socket.ok ? "Slack offered a connection address" : socket.error);

// ---------- Linear ----------
async function linear(query: string) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { Authorization: env("LINEAR_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  return res.json();
}

console.log("\nLinear");
const viewer = await linear("{ viewer { name } }");
report(!!viewer.data?.viewer, "API key works", viewer.data ? `acting as "${viewer.data.viewer.name}"` : JSON.stringify(viewer.errors?.[0]?.message));

const teams = await linear("{ teams { nodes { key name } } }");
const keys: string[] = teams.data?.teams?.nodes?.map((t: { key: string }) => t.key) ?? [];
report(keys.includes(config.linear.team_key), `Can see the test team (${config.linear.team_key})`, `teams visible: ${keys.join(", ") || "none"}`);
report(!keys.includes("PROD"), "Cannot see PROD", keys.includes("PROD") ? "the key can see PROD. Limit it to the test team." : "good, PROD is out of reach");

const states = await linear(`{ teams(filter: { key: { eq: "${config.linear.team_key}" } }) { nodes { states { nodes { name } } } } }`);
const stateNames: string[] = states.data?.teams?.nodes?.[0]?.states?.nodes?.map((s: { name: string }) => s.name) ?? [];
report(stateNames.includes("Triage"), "Test team statuses readable", stateNames.join(", "));
