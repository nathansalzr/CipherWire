// npm run load: 250 rooms, 500 connections, each sending one message a second for 15 seconds,
// against a relay in its own process. The only changed limits are the per-address ones, because
// here everyone has the same address.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { LIMITS } from '../relay/limits.js';
import { pair, room, sleep, startRelay } from '../relay/testing.js';

const ROOMS = LIMITS.connections / 2;
const SECONDS = 15;
const MAX_MB = 200;
const MAX_DELAY_MS = 250;
const megabytes = () => Math.round(process.memoryUsage.rss() / 1024 / 1024);

if (process.argv[2] === 'relay') {
  const relay = await startRelay({
    limits: { connectionsPerAddress: 1000, socketsPerAddress: 1000, joinsPerMinute: 1e6, tickMs: LIMITS.tickMs },
  });
  let peak = megabytes();
  setInterval(() => { peak = Math.max(peak, megabytes()); }, 200);
  process.on('message', () => process.send({ peak, ...relay.counts() }));
  process.send({ port: relay.port, publicOrigin: relay.publicOrigin, atStart: peak });
} else {
  const child = fork(fileURLToPath(import.meta.url), ['relay']);
  const [relay] = await once(child, 'message');
  const pairs = [];
  for (let i = 0; i < ROOMS; i += 25) pairs.push(...(await Promise.all(Array.from({ length: 25 }, (_, k) => pair(relay, room(i + k))))));

  const delays = [];
  let sent = 0;
  for (const pairing of pairs) {
    for (const client of pairing) {
      client.socket.on('message', (data) => delays.push(performance.now() - data.readDoubleLE(0)));
    }
  }
  const timers = pairs.flat().map(({ socket }) => setTimeout(() => {
    const say = () => {
      const frame = Buffer.alloc(272); // the size of a short message
      frame.writeDoubleLE(performance.now(), 0);
      socket.send(frame);
      sent += 1;
    };
    say();
    timers.push(setInterval(say, 1000));
  }, Math.random() * 1000));
  await sleep(SECONDS * 1000);
  timers.forEach((timer) => clearInterval(timer));
  await sleep(500);

  child.send('report');
  const [report] = await once(child, 'message');
  delays.sort((a, b) => a - b);
  const p99 = Math.round(delays[Math.floor(delays.length * 0.99)]);
  console.log({ connections: report.connections, sent, received: delays.length, p99Ms: p99, memoryAtStartMb: relay.atStart, memoryPeakMb: report.peak, errors: report.errors });
  child.kill();
  const good = report.connections === ROOMS * 2 && delays.length === sent && p99 < MAX_DELAY_MS && report.peak < MAX_MB && report.errors === 0;
  console.log(good ? 'Within limits.' : `Too slow, too big or lost messages. Allowed: ${MAX_DELAY_MS} ms, ${MAX_MB} MB.`);
  process.exit(good ? 0 : 1);
}
