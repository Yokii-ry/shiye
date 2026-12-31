// A versioned binary envelope. No password, separately stored verifier or plaintext.
const header = new TextEncoder().encode('SHIYE01\n');
const maxSize = 65536;
const check = bytes => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 53 || bytes.length > maxSize ||
      !header.every((b,i) => bytes[i] === b)) throw new Error('format');
};
async function derive(password, salt, usage) {
  const raw = new TextEncoder().encode(password);
  try {
    const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({name:'PBKDF2', salt, iterations:600000, hash:'SHA-256'},
      base, {name:'AES-GCM', length:256}, false, [usage]);
  } finally { raw.fill(0); }
}
export async function seal(profile, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt, 'encrypt');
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

export async function unlock(bytes, credential) {
  check(bytes);
  const key = typeof credential === 'string' ?
    await derive(credential, bytes.subarray(8,24), 'decrypt') : credential;
  const clear = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(24,36), additionalData:header},
    key, bytes.subarray(36));
  try {
    return {profile:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear)), key};
  } finally { new Uint8Array(clear).fill(0); }
}
export async function readPackage(file) {
  if (!file || !/\.shiye$/i.test(file.name) || file.size > maxSize) throw new Error('file');
  const bytes = new Uint8Array(await file.arrayBuffer());
  check(bytes);
  return bytes;
}

// Keys use IndexedDB's structured clone. Never fall back to storing raw key bytes.
export function localRecord(action, record) {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open('shiye:' + new URL('./', location.href).pathname, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onerror = request.onblocked = () => reject(new Error('database'));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('settings', action === 'load' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('settings');
        const op = action === 'load' ? store.get(1) :
          action === 'remove' ? store.delete(1) : store.put(record,1);
        tx.oncomplete = () => resolve(op.result);
        tx.onabort = () => reject(new Error('storage'));
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
