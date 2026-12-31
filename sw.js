// Only the fixed app shell is cacheable. No user file or arbitrary request can reach the server.
const root = self.registration.scope;
const prefix = 'shiye-web-' + encodeURIComponent(root) + '::';
// Begin generated cache index
const version = prefix + '734779c148d09304';
const assets = {
  "index.html": "1bd88d179c1d8a55e27a8618211de181a5a8ad20eabfe2db06ab343c3d459cb7",
  "app.js": "f553377e4fb30458f8489890443cf975450fdd31cf7c15a972946c7c725b5eef",
  "app.css": "036e8e346c6581f0a09fdaa9d1fd11d963eb070ffd07590d37b0fb61e9ce96cc",
  "zip.js": "6240f9d4a948ee4d753668e5954e123476488e745d2776aecbc5d0b754a2f197",
  "worker.js": "74939b16723bab2b05413852038599678fce1e20f37ebecad36fbfdda216b680",
  "rules.js": "f29ec8e9f2b32b1734beb2135de9a5679eef17cb693ef0394be040481b1c3259",
  "profile.js": "24a8f8d5118eda58ae5dc943a9aba691c44f357bef58d901748d88e060065bdf",
  "vault.js": "8318a8e3996ab1133a7c6e3d0f3160b74629ef6917370d48ad5891aef976d09c",
  "account.js": "a32f100b86e238bb20207f907d909f8f7742f24b3d76c9d2e28e7aa6e25edf09",
  "categories.js": "eeb374f1b2724f1c4c7638f62ddb2033b3f9bb28e63f897f13dcd9073dcff8a7",
  "one-library.js": "8111f922050650350f96b78425aee90e2e67c3f6f5df4dbdef0b63cacea8933d",
  "manifest.webmanifest": "e3878b9fb358dcd6c613f11b30c2c486906c9bed378863b3757f656c8dead925",
  "icon-180_v4.png": "cbaa8fc13e06ec0fb1afb7109d601d88e77084839e27eadd31e4634d72bfd5f2",
  "icon-192_v4.png": "f7cf75031418fd3868fed47b3bd11231bd150b4c22bcb220963d2c05f0ca45ae",
  "icon-512_v4.png": "cbcec47e7d9cbbae012bf5cf6635d0a47552c5bf02a953ad94b3570531bb1308",
  "press.webp": "23220a1bb4763685d0567b3abd039ea10b402e5efaf456335ce35c1f3f0924bb"
};
// End generated cache index
const targets = new Map(Object.entries(assets).map(([path,hash])=>[new URL(path,root).href, hash]));
const local = self.location.protocol==='https:' || ['127.0.0.1','localhost'].includes(self.location.hostname);
async function digest(response) {
  const sum = await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer());
  return Array.from(new Uint8Array(sum), n=>n.toString(16).padStart(2,'0')).join('');
}
async function install() {
  if (!local) throw new Error('HTTPS required');
  const store = await caches.open(version);
  await Promise.all([...targets].map(async ([url, hash])=>{
    const response = await fetch(url, {method:'GET',cache:'no-store',credentials:'same-origin',redirect:'error',mode:'same-origin',referrerPolicy:'no-referrer'});
    if (!response.ok || (await digest(response)) !== hash) throw new Error('Incomplete shell');
    await store.put(url,response);
  }));
}
async function complete() {
  const store = await caches.open(version);
  const results = await Promise.all([...targets].map(async ([url,hash])=>{
    const response = await store.match(url);
    return response && (await digest(response)) === hash;
  }));
  return results.every(Boolean);
}
self.addEventListener('install',e=>e.waitUntil(install().then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  const names = await caches.keys();
  await Promise.all(names.filter(n=>n.startsWith(prefix) && n!==version).map(n=>caches.delete(n)));
  await self.clients.claim();
})()));
self.addEventListener('message',e=>{
  const port=e.ports[0];
  if (!port || !['verify','repair'].includes(e.data)) return;
  e.waitUntil((async()=>{
    try {
      if (e.data === 'repair') await install();
      port.postMessage(await complete() ? 'complete' : 'incomplete');
    } catch { port.postMessage('incomplete'); }
  })());
});
self.addEventListener('fetch',e=>{
  const request=e.request;
  const key=request.url===root ? new URL('index.html',root).href : request.url;
  if (!local || request.method!=='GET' || !targets.has(key)) {
    e.respondWith(new Response(null,{status:403})); return;
  }
  e.respondWith((async()=>{
    const store=await caches.open(version);
    const hit=await store.match(key);
    if (hit) return hit;
    // Only a missing static resource may be recovered, always from the same origin.
    try {
      const response = await fetch(key,{method:'GET',credentials:'same-origin',cache:'no-store',mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'});
      if (!response.ok || (await digest(response))!==targets.get(key)) throw new Error('Unknown asset');
      await store.put(key,response.clone());
      return response;
    } catch {
      return new Response('离线程序文件已被清理。请联网并用原来的 HTTPS 地址重新打开。',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
    }
  })());
});
