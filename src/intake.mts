// STAND-IN INTAKE (testing only, deleted at go-live).
// Does what Linear's own Slack integration does in live use:
//   a new message in the request channel -> a ticket in Triage -> "Ticket created" in the thread.
// The agent is separate and starts only after it sees that reply (decisions 37, 45).

import { config } from "./env.mts";
import { replyInThread, permalink } from "./slack.mts";
import { teamAndTriage, createIssue } from "./linear.mts";
import { isNewRequest, makeTitle, makeDescription, type SlackMessage } from "./intake-rules.mts";
import { Store } from "./store.mts";
import { log } from "./socket.mts";

export async function makeIntake() {
  const channel = config.slack.request_channel_id;
  const store = new Store(new URL("../state/intake.json", import.meta.url).pathname);
  const { teamId, triageStateId } = await teamAndTriage(config.linear.team_key);

  return async function handle(msg: SlackMessage) {
    if (!isNewRequest(msg, channel)) return;
    const ts = msg.ts!;

    // Idempotency: the same Slack message never becomes two tickets.
    const already = store.get(channel, ts);
    if (already) return log(`intake: message ${ts} already became ${already.ticket}`);

    const link = await permalink(channel, ts);
    const issue = await createIssue({ teamId, stateId: triageStateId, title: makeTitle(msg.text!), description: makeDescription(msg.text!, link) });
    store.save(channel, ts, { ticket: issue.identifier, url: issue.url, text: msg.text!, at: new Date().toISOString() });
    log(`intake: created ${issue.identifier}`);

    await replyInThread(channel, ts, `Ticket created: <${issue.url}|${issue.identifier}>`);
  };
}
