const CACHE_NAME = "my-finance-shell-v7";
const SUPABASE_LIB = "https://unpkg.com/@supabase/supabase-js@2.119.0/dist/umd/supabase.js";
const APP_SHELL = ["./", "./manifest.webmanifest", "./favicon.svg"];
self.addEventListener("install", event => { event.waitUntil(caches.open(CACHE_NAME).then(cache => Promise.all([cache.addAll(APP_SHELL), cache.add(new Request(SUPABASE_LIB, {mode:"cors"})).catch(() => {})]))); self.skipWaiting(); });
self.addEventListener("activate", event => { event.waitUntil(Promise.all([caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))), self.clients.claim()])); });
self.addEventListener("fetch", event => {
 const request=event.request;
 if(request.method!=="GET"||(new URL(request.url).origin!==self.location.origin&&request.url!==SUPABASE_LIB))return;
 if(request.mode==="navigate"){event.respondWith(fetch(request).then(response=>{const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put("./",copy));return response}).catch(()=>caches.match("./")));return}
 event.respondWith(caches.match(request).then(cached=>cached||fetch(request).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put(request,copy))}return response})));
});
self.addEventListener("push",event=>{
 let payload={};try{payload=event.data?event.data.json():{}}catch(_){payload={title:"My Finance",body:event.data?event.data.text():"Ada pengingat keuangan."}}
 event.waitUntil(self.registration.showNotification(payload.title||"My Finance",{body:payload.body||"Ada pengingat keuangan untuk diperiksa.",icon:"./favicon.svg",badge:"./favicon.svg",tag:payload.tag||"niell-finance-reminder",renotify:false,data:{url:payload.url||"./?source=notification"}}));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();const target=new URL(event.notification.data?.url||"./",self.location.origin).href;
 event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});for(const client of windows){if("focus"in client){await client.focus();if("navigate"in client)await client.navigate(target);return}}if(self.clients.openWindow)await self.clients.openWindow(target)})());
});
