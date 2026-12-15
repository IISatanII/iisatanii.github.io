self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=='GET'||![location.host,'cdn.jsdelivr.net','cdnjs.cloudflare.com','fonts.googleapis.com','fonts.gstatic.com'].includes(u.host))return;
 e.respondWith(fetch(e.request).then(r=>{const copy=r.clone();caches.open('sentience').then(c=>c.put(e.request,copy));return r}).catch(()=>caches.match(e.request)));
});
