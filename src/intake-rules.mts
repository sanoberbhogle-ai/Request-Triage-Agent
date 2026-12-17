import { DIVIDER } from "./agent-rules.mts";

// The stand-in intake's rules, as plain functions with no network calls, so they can be tested.
// In live use, Linear's own Slack integration does the intake. This stand-in is deleted at go-live.

export type SlackMessage = {
  type?: string;
  subtype?: string;
  channel?: string;
  ts?: string;
  thread_ts?: string;
  text?: string;
  user?: string;
  bot_id?: string;
};

// Which Slack messages count as a new request?
// Only a new top-level message from a person, in the request channel.
export function isNewRequest(msg: SlackMessage, requestChannelId: string): boolean {
  if (msg.type !== "message") return false;
  if (msg.channel !== requestChannelId) return false;
  if (msg.subtype) return false; // edits, deletes, joins, bot posts
  if (msg.bot_id) return false; // never react to a bot, including ourselves
  if (msg.thread_ts && msg.thread_ts !== msg.ts) return false; // a reply in a thread, not a new request
  if (!msg.text?.trim()) return false;
  return true;
}

// Turns Slack's markup into plain text: <@U123> -> @someone, <https://x|label> -> label, <https://x> -> https://x
export function plainText(text: string): string {
  return text
    .replace(/<@[A-Z0-9]+>/g, "@someone")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
    .replace(/<([^>]+)>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

// Title: the first non-empty line, shortened. Linear's integration does something similar.
export function makeTitle(text: string, maxLength = 80): string {
  const firstLine = plainText(text).split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = firstLine.replace(/^[*_~`>•\-\s]+/, "").replace(/[*_~`]/g, "").trim();
  if (!title) return "Request from Slack";
  return title.length > maxLength ? title.slice(0, maxLength - 1).trimEnd() + "…" : title;
}

// Description: the original message under the divider (decision 36).
// The agent will later add its summary block above the divider.
export function makeDescription(text: string, slackLink: string): string {
  return [
    DIVIDER,
    "",
    plainText(text),
    "",
    `Slack thread: ${slackLink}`,
  ].join("\n");
}

// Same words posted again? Compare the text after tidying spaces and case.
export function sameWords(a: string, b: string): boolean {
  const tidy = (s: string) => plainText(s).toLowerCase().replace(/\s+/g, " ").trim();
  return tidy(a) === tidy(b);
}
