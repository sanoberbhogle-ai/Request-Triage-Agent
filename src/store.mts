// Remembers which Slack messages already became tickets, so the same message never makes two (idempotency).
// Kept in a local file for testing. state/ is not shared and not committed.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type Handled = { ticket: string; url: string; text: string; at: string };

export class Store {
  private path: string;
  private data: Record<string, Handled>;

  constructor(path: string) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  }

  // The key is the Slack message's channel and timestamp, which Slack treats as its unique id.
  private key(channel: string, ts: string) {
    return `${channel}:${ts}`;
  }

  get(channel: string, ts: string): Handled | undefined {
    return this.data[this.key(channel, ts)];
  }

  save(channel: string, ts: string, handled: Handled) {
    this.data[this.key(channel, ts)] = handled;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2) + "\n");
  }

  all(): Handled[] {
    return Object.values(this.data);
  }
}
