// Socket Mode: the doorbell (decision 27). Slack sends each new event down one private line.
// Keeps retrying forever if the network drops, waiting a little longer each time (up to 1 minute).

import { slack } from "./slack.mts";
import { secret } from "./env.mts";

export function log(...parts: unknown[]) {
  console.log(new Date().toLocaleTimeString(), ...parts);
}

export function listen(onEvent: (event: any) => void, onConnected: () => void) {
  let failures = 0;

  async function connect() {
    try {
      const { url } = await slack("apps.connections.open", {}, secret("SLACK_APP_TOKEN"));
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => { failures = 0; log("connected to Slack"); onConnected(); });
      ws.addEventListener("message", (msg) => {
        const envelope = JSON.parse(String(msg.data));
        // Every delivery must be acknowledged quickly, or Slack sends it again.
        if (envelope.envelope_id) ws.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
        if (envelope.type === "events_api") onEvent(envelope.payload.event);
        if (envelope.type === "disconnect") ws.close(); // Slack asks us to reconnect from time to time
      });
      ws.addEventListener("close", () => retry("connection closed"));
    } catch (err) {
      retry(`could not connect (${(err as Error).message})`);
    }
  }

  function retry(why: string) {
    failures++;
    const wait = Math.min(60, 2 ** failures); // 2, 4, 8, 16, 32, 60, 60... seconds
    log(`${why}, retrying in ${wait} seconds`);
    setTimeout(connect, wait * 1000);
  }

  connect();
}
