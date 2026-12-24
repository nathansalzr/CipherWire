// Starts the relay: node relay/start.js <folder with the built page>
import { createRelay } from './relay.js';
import { readSettings } from './settings.js';
import { loadFiles } from './site.js';

function stop(message) {
  console.error(message);
  process.exit(1);
}

let settings;
let files;
try {
  settings = readSettings(process.env);
  files = loadFiles(process.argv[2] ?? 'dist');
} catch (error) {
  stop(`CipherWire can't start: ${error.message}`);
}

const { host, port, publicOrigin, logSeconds } = settings;
const relay = createRelay({ ...settings, files });

relay.server.on('error', (error) => {
  if (relay.server.listening) return; // one failed connection, already counted
  stop(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Stop the other program, or set PORT to another number.`
    : `CipherWire can't start: ${error.code}`);
});
relay.server.on('close', () => process.exit(1)); // without a listener it is no use
relay.server.listen(port, host, () => console.log(`CipherWire is running at ${publicOrigin} (Ctrl+C stops it)`));

// Totals only, and only when something happened.
let last = JSON.stringify(relay.totals);
setInterval(() => {
  const now = JSON.stringify(relay.totals);
  if (now !== last) console.log(now);
  last = now;
}, logSeconds * 1000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    relay.server.removeAllListeners('close');
    await relay.close();
    process.exit(0);
  });
}
