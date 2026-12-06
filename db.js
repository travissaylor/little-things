// Tiny IndexedDB wrapper. All app data lives in one database with five stores.
//   items  – tracked items (daily/weekly), never hard-deleted
//   marks  – current state of each day×item / week×item cell (last write wins)
//   notes  – one free-text note per day
//   events – append-only log of every change, with timestamps
//   meta   – small key/value settings (lastBackupAt, seeded, …)

const DB_NAME = 'little-things';
const DB_VERSION = 1;
let dbPromise;

export function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('items', { keyPath: 'id' });
        db.createObjectStore('marks', { keyPath: 'key' });
        db.createObjectStore('notes', { keyPath: 'date' });
        db.createObjectStore('events', { keyPath: 'id' });
        db.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export async function getAll(store) {
  const db = await openDB();
  const tx = db.transaction(store);
  const req = tx.objectStore(store).getAll();
  await finished(tx);
  return req.result;
}

// Write several stores in one transaction: write({ marks: [m], events: [e] }).
export async function write(changes) {
  const names = Object.keys(changes).filter((n) => changes[n]?.length);
  if (!names.length) return;
  const db = await openDB();
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) {
    const os = tx.objectStore(name);
    for (const value of changes[name]) os.put(value);
  }
  await finished(tx);
}
