// Checks that .env has the three secrets in the right shape.
// It never prints a secret. It only prints pass or fail for each one.

import { readFileSync } from "node:fs";

const expected = [
  { name: "SLACK_BOT_TOKEN", prefix: "xoxb-" },
  { name: "SLACK_APP_TOKEN", prefix: "xapp-" },
  { name: "LINEAR_API_KEY", prefix: "lin_api_" },
];

const text = readFileSync(new URL("../.env", import.meta.url), "utf8");
const values = new Map<string, string>();
for (const line of text.split(/\r?\n/)) {
  const match = line.match(/^([A-Z_]+)=(.*)$/);
  if (match) values.set(match[1], match[2]);
}

let allGood = true;
for (const { name, prefix } of expected) {
  const value = values.get(name) ?? "";
  const problems: string[] = [];
  if (!value) problems.push("missing");
  else {
    if (!value.startsWith(prefix)) problems.push(`should start with ${prefix}`);
    if (/\s/.test(value)) problems.push("contains a space or line break");
    if (/["'“”‘’]/.test(value)) problems.push("contains quote marks");
    if (/[^\x21-\x7e]/.test(value)) problems.push("contains an unusual character (TextEdit smart text?)");
    if (value.length < 20) problems.push("looks too short");
  }
  if (problems.length) allGood = false;
  console.log(`${problems.length ? "FAIL" : "ok  "}  ${name}${problems.length ? ": " + problems.join(", ") : ""}`);
}
console.log(allGood ? "\nAll three secrets look right." : "\nFix the lines marked FAIL, save, and run this again.");
