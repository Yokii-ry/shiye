// A versioned binary envelope. No password, separately stored verifier or plaintext.
const header = new TextEncoder().encode('SHIYE01\n');
const maxSize = 65536;
const check = bytes => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 53 || bytes.length > maxSize ||
      !header.every((b,i) => bytes[i] === b)) throw new Error('format');
};
async function derive(password, salt, usages) {
  const raw = new TextEncoder().encode(password);
  try {
    const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({name:'PBKDF2', salt, iterations:600000, hash:'SHA-256'},
      base, {name:'AES-GCM', length:256}, false, usages);
  } finally { raw.fill(0); }
}
export async function seal(profile, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return encryptProfile(profile, salt, await derive(password, salt, ['encrypt']));
}
async function encryptProfile(profile, salt, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(profile));
  try {
    const encrypted = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:header}, key, plain);
    const bytes = new Uint8Array(36 + encrypted.byteLength);
    bytes.set(header);
    bytes.set(salt,8);
    bytes.set(iv,24);
    bytes.set(new Uint8Array(encrypted),36);
    check(bytes);
    return bytes;
  } finally { plain.fill(0); }
}

function decryptProfile(bytes, key) {
  return crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(24,36), additionalData:header},
    key, bytes.subarray(36));
}
export async function unlock(bytes, credential, {editable = false} = {}) {
  check(bytes);
  // Only a fresh password unlock can request additional usages. A remembered
  // CryptoKey keeps exactly the permissions with which it was originally saved.
  const key = typeof credential === 'string' ?
    await derive(credential, bytes.subarray(8,24), editable ? ['encrypt','decrypt'] : ['decrypt']) : credential;
  const clear = await decryptProfile(bytes, key);
  try {
    return {profile:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear)), key};
  } finally { new Uint8Array(clear).fill(0); }
}
export async function saveRevision(data, bytes, key) {
  check(bytes);
  if (key?.extractable !== false || !key.usages.includes('encrypt') || !key.usages.includes('decrypt')) {
    throw new Error('read-only');
  }
  // Verify the unlocked session against this exact package before using its
  // salt. Only the salt is reused; encryptProfile generates a new IV each time.
  const source = new Uint8Array(bytes);
  const previous = await decryptProfile(source, key);
  new Uint8Array(previous).fill(0);
  return encryptProfile(data, source.subarray(8,24), key);
}
export async function readPackage(file) {
  if (!file || !/\.shiye$/i.test(file.name) || file.size > maxSize) throw new Error('file');
  const bytes = new Uint8Array(await file.arrayBuffer());
  check(bytes);
  return bytes;
}

// The random revision identifies a local write, including a fresh login with
// the very same file. Old records have no revision, so compare their encrypted
// bytes and remember setting as well. No new fields go in the .shiye file.
function sameRecord(current, expected) {
  if (!current || !expected) return !current && !expected;
  return current.revision === expected.revision &&
    Boolean(current.key) === expected.remembered &&
    current.bytes.length === expected.bytes.length &&
    current.bytes.every((value, i) => value === expected.bytes[i]);
}

// Check and modify record 1 in a single read/write transaction. A notification
// can arrive late or never arrive, so it cannot serve as the write guard.
export function localRecord(action, record, expected) {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open('shiye:' + new URL('./', location.href).pathname, 1);
    let abandoned = false;
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onerror = request.onblocked = () => {
      abandoned = true;
      reject(new Error('database'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (abandoned) { db.close(); return; }
      try {
        const tx = db.transaction('settings', action === 'load' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('settings');
        const op = store.get(1);
        let stale = false, next;
        if (action !== 'load') op.onsuccess = () => {
          const current = op.result;
          if (!sameRecord(current, expected) || (!current && action !== 'save')) {
            stale = true;
            tx.abort();
            return;
          }
          if (action === 'remove') { store.delete(1); return; }
          if (!['save','replace','logout'].includes(action)) { tx.abort(); return; }
          // Logout revokes automatic access without ever writing back a
          // stale in-memory copy. Keys are only stored via structured clone.
          const value = action === 'logout' ? {bytes:current.bytes} : record;
          next = {...value, revision:crypto.randomUUID()};
          store.put(next,1);
        };
        tx.oncomplete = () => resolve(action === 'load' ? op.result : next);
        tx.onabort = () => reject(new Error(stale ? 'record-changed' : 'storage'));
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
