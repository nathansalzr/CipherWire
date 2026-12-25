// Counts per visitor address, in memory only. Nothing here is written down.
import net from 'node:net';

// Allows a burst, then a steady rate.
export class Allowance {
  constructor(perSecond, burst) {
    Object.assign(this, { perSecond, burst, left: burst, at: performance.now() });
  }

  #refill() {
    const now = performance.now();
    this.left = Math.min(this.burst, this.left + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
  }

  take() {
    this.#refill();
    if (this.left < 1) return false;
    this.left -= 1;
    return true;
  }

  get isFull() {
    this.#refill();
    return this.left === this.burst;
  }
}

// One visitor can have a whole /64 of IPv6 addresses, so those count as one. Anything that is
// not an address shares one place, so leaving the header out gains nothing.
export function addressGroup(address) {
  if (net.isIPv4(address ?? '')) return address;
  if (!net.isIPv6(address ?? '')) return 'unknown';
  const [head, tail] = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1).split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const parts = tail === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
  const mapped = parts.slice(0, 5).every((part) => part === '0') && parts[5] === 'ffff';
  return mapped ? `v4 ${parts[6]}:${parts[7]}` : parts.slice(0, 4).join(':');
}

// The /48 around an IPv6 address: its first three groups. IPv4 has nothing like it.
const networkOf = (group) => (group.startsWith('v4') || !group.includes(':') ? null : group.split(':').slice(0, 3).join(':'));

export class Addresses {
  #all = new Map();
  #networks = new Map(); // network -> { sockets, connections } that are open
  #joinsPerMinute;

  constructor(joinsPerMinute) {
    this.#joinsPerMinute = joinsPerMinute;
  }

  get(address) {
    const group = addressGroup(address);
    if (!this.#all.has(group)) {
      this.#all.set(group, { sockets: 0, connections: 0, joins: new Allowance(this.#joinsPerMinute / 60, this.#joinsPerMinute) });
    }
    return this.#all.get(group);
  }

  // How many connections or sockets this address has, and its whole network.
  using(address, what) {
    return { address: this.get(address)[what], network: this.#networks.get(networkOf(addressGroup(address)))?.[what] ?? 0 };
  }

  // Counts one of 'connections' or 'sockets'. -> a function that gives it back
  take(address, what) {
    const entry = this.get(address);
    const network = networkOf(addressGroup(address));
    const add = (n) => {
      entry[what] += n;
      if (network === null) return;
      const total = this.#networks.get(network) ?? { sockets: 0, connections: 0 };
      total[what] += n;
      if (total.sockets || total.connections) this.#networks.set(network, total);
      else this.#networks.delete(network);
    };
    add(1);
    return () => add(-1);
  }

  // Forgets everyone who left and has no recent joins to remember.
  sweep() {
    for (const [group, entry] of this.#all) {
      if (entry.sockets === 0 && entry.connections === 0 && entry.joins.isFull) this.#all.delete(group);
    }
  }

  get connected() {
    return [...this.#all.values()].filter((entry) => entry.connections > 0).length;
  }

  get remembered() {
    return this.#all.size;
  }
}
