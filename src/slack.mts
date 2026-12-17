// Small Slack helpers. Uses Slack's Web API with the bot token.

import { config, secret } from "./env.mts";

export async function slack(method: string, params: Record<string, string>, token = secret("SLACK_BOT_TOKEN")) {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Slack ${method} failed: ${data.error}`);
  return data;
}

// Rule (decision 37): the bot always replies in the request's thread, never top-level, never a DM.
// That is why there is no function here for posting a top-level message.
export async function replyInThread(channel: string, threadTs: string, text: string) {
  return slack("chat.postMessage", { channel, thread_ts: threadTs, text, unfurl_links: "false" });
}

export async function permalink(channel: string, ts: string): Promise<string> {
  const data = await slack("chat.getPermalink", { channel, message_ts: ts });
  return data.permalink;
}

// The one top-level post the bot may make: in the PM's private review channel, never anywhere else.
// The channel comes from config, not from the caller, so it cannot be pointed at another channel.
export async function postToReviewChannel(text: string) {
  return slack("chat.postMessage", { channel: config.slack.review_channel_id, text, unfurl_links: "false" });
}

// The original request: the first message of the thread.
export async function threadParent(channel: string, threadTs: string): Promise<{ text: string; user?: string } | null> {
  const data = await slack("conversations.replies", { channel, ts: threadTs, limit: "1" });
  return data.messages?.[0] ?? null;
}

// 👀 while the agent is working (decision 49). Needs the reactions:write permission.
// A reaction is never worth failing over, so errors are only logged.
export async function react(channel: string, ts: string, add: boolean, name = "eyes") {
  try {
    await slack(add ? "reactions.add" : "reactions.remove", { channel, timestamp: ts, name });
  } catch (err) {
    const msg = (err as Error).message;
    if (!/already_reacted|no_reaction/.test(msg)) console.log(new Date().toLocaleTimeString(), `emoji skipped: ${msg}`);
  }
}
