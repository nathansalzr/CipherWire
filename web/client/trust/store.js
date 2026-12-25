// What this browser remembers, in IndexedDB. It is used instead of localStorage because it
// can hold a private key the page itself can't read, and can check and change in one step.
const NAME = 'cipherwire';
const VERSION = 1;
// identity: our own key. rooms: the secret of each link, and whose key belongs in it.
export const STORES = ['identity', 'rooms'];

const result = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function openStore() {
  const opening = indexedDB.open(NAME, VERSION);
  opening.onupgradeneeded = () => STORES.forEach((name) => opening.result.createObjectStore(name));
  const db = await result(opening);
  // A later version in another tab must not wait for this one.
  db.onversionchange = () => db.close();
  // Tells other tabs that something was saved, not what: they look for themselves.
  const tabs = new BroadcastChannel(NAME);

  // Runs `work` as one step: other tabs see all of its changes or none, and nothing changes
  // between its reads and its writes. Inside, only wait for tx calls: waiting for anything
  // else, such as WebCrypto, ends the step early.
  async function change(names, work) {
    const transaction = db.transaction(names, 'readwrite', { durability: 'strict' });
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('not saved'));
    });
    done.catch(() => {}); // reported below
    let changed = false;
    const write = (request) => {
      changed = true;
      return result(request);
    };
    const tx = {
      get: (name, key) => result(transaction.objectStore(name).get(key)),
      put: (name, key, value) => write(transaction.objectStore(name).put(value, key)),
      clear: (name) => write(transaction.objectStore(name).clear()),
    };
    let answer;
    try {
      answer = await work(tx);
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // it had already ended
      }
      throw error;
    }
    await done; // saved for real, not only asked for
    if (changed) tabs.postMessage(null);
    return answer;
  }

  return {
    change,
    // async, so that a closed database is a rejected promise here too
    get: async (name, key) => result(db.transaction(name).objectStore(name).get(key)),
    async entries(name) {
      const saved = db.transaction(name).objectStore(name);
      const [keys, values] = await Promise.all([result(saved.getAllKeys()), result(saved.getAll())]);
      return keys.map((key, i) => [key, values[i]]);
    },
    onOtherTab: (heard) => tabs.addEventListener('message', () => heard()),
    count: async (name) => result(db.transaction(name).objectStore(name).count()),
  };
}

// Removes everything, also while other tabs are open (deleting the database would wait for them).
export const forgetDevice = (store) => store.change(STORES, (tx) => Promise.all(STORES.map((name) => tx.clear(name))));
