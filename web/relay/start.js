// Starts the relay: node relay/start.js <folder with the built page>
import net from 'node:net';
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

const { hosts, port, publicOrigin, logSeconds } = settings;
const relay = createRelay({ ...settings, files });

// One server can listen on one address. For another there is a second door to the same server.
// Each door counts its own sockets. That is fine here: only this computer has two.
const doors = hosts.map((host, i) => {
  if (i === 0) return { host, door: relay.server };
  const door = net.createServer((socket) => relay.server.emit('connection', socket));
  door.maxConnections = relay.server.maxConnections;
  return { host, door };
});

const open = ({ host, door }) => new Promise((resolve) => {
  door.on('error', (error) => {
    if (door.listening) return; // one failed connection, already counted
    // A computer without IPv6 has no second address, so nobody else can have it either.
    if (door !== relay.server && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) resolve();
    else {
      stop(error.code === 'EADDRINUSE'
        ? `Port ${port} is already in use. Stop the other program, or set PORT to another number.`
        : `CipherWire can't start: ${error.code}`);
    }
  });
  door.on('close', () => process.exit(1)); // without a listener it is no use
  door.listen(port, host, resolve);
});
for (const door of doors) await open(door);
console.log(`CipherWire is running at ${publicOrigin} (Ctrl+C stops it)`);

// Totals only, and only when something happened.
let last = JSON.stringify(relay.totals);
setInterval(() => {
  const now = JSON.stringify(relay.totals);
  if (now !== last) console.log(now);
  last = now;
}, logSeconds * 1000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    for (const { door } of doors) door.removeAllListeners('close');
    for (const { door } of doors.slice(1)) door.close();
    await relay.close();
    process.exit(0);
  });
}
