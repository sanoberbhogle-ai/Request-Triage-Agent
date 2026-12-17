// Starts everything on ONE Slack connection.
// (Slack splits events between connections, so the stand-in and the agent must share one.)
//
// Run: npm start     Stop: Ctrl+C

import { config, usingExampleConfig } from "./env.mts";

if (usingExampleConfig) {
  console.error("config.json is missing. Copy config.example.json to config.json and fill in your channel and user IDs.");
  process.exit(1);
}
import { listen, log } from "./socket.mts";
import { makeAgent } from "./agent.mts";
import { makeIntake } from "./intake.mts";

// One event at a time, in order, so nothing races.
let queue: Promise<unknown> = Promise.resolve();
function run(job: () => Promise<unknown>) {
  queue = queue.then(job).catch((err) => log("ERROR", err.message));
}

const agent = await makeAgent(run);
// The stand-in only runs in testing. In live use, Linear's own integration creates the tickets.
const intake = config.environment === "test" ? await makeIntake() : null;

listen(
  (event) => {
    if (intake) run(() => intake(event));
    run(() => agent.handle(event));
  },
  () => run(() => agent.catchUp()),
);
// The escalation clock (decision 50). Runs in the same queue, so it never races a reply.
setInterval(() => run(() => agent.tick()), 15_000);
// Closing the loop (decision 54): tell the requester when the PM sets a roadmap stage.
setInterval(() => run(() => agent.checkStages()), 15_000);
// ...and when the PM changes the status (decision 61).
setInterval(() => run(() => agent.checkStatuses()), 15_000);
log(`watching ${config.slack.request_channel_name}${intake ? " (with the stand-in intake)" : ""}`);
