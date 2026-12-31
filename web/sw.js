// Only the fixed app shell is cacheable. No user file or arbitrary request can reach the server.
const root = self.registration.scope;
const prefix = 'shiye-web-' + encodeURIComponent(root) + '::';
// Begin generated cache index
const version = prefix + '9be1fee9d13a72eb';
const assets = {
  "index.html": "becf44fdfd554d7497669178b535b376825e88673ca87d9d8b2639c2ed714f7d",
  "app.js": "ec9fc963eaeefc395f5e3b3d8144608d7f310886db3ca6d5472273698752bba4",
  "app.css": "a2a999bc7e10bcffcac19d07944bf687fc0e6d873f3008bd91e89088c0e4c9e8",
  "zip.js": "72284a0611c320ff23bd9e4b47f39dc56b75ca31b0959e41473a0510d202cd60",
  "worker.js": "bf51126b9924491da3f79787b1f34e6030b34f4dd0e8d931b88eacb0cf0206e5",
  "rules.js": "6080d7f7906977cb6e326a81e1ef05027a41544bb487a33c50b1024ea48bfe79",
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
