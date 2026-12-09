// دليني — الخادم: بلاغات + تأكيد + اقتراح أماكن + لوحة تحكم (PostgreSQL)
// التشغيل: DATABASE_URL=postgres://... ADMIN_PASSWORD=كلمة_سر_قوية node server.js
const express=require('express'),{Pool,types}=require('pg'),crypto=require('crypto');
types.setTypeParser(20,v=>+v); // BIGINT -> number
const URL_=process.env.DATABASE_URL;if(!URL_){console.error('حدّد DATABASE_URL');process.exit(1)}
let ext=false;try{ext=new URL(URL_).hostname.includes('.')}catch{}
const pool=new Pool({connectionString:URL_,ssl:ext?{rejectUnauthorized:false}:false,max:10});
// يحوّل ? إلى $1,$2…
const Q=async(sql,p=[])=>{let i=0;return(await pool.query(sql.replace(/\?/g,()=>'$'+(++i)),p)).rows};
const one=async(sql,p)=>(await Q(sql,p))[0];
const w=f=>(q,s,n)=>f(q,s,n).catch(e=>{console.error(e);if(!s.headersSent)s.sendStatus(500)});
const init=()=>pool.query(`CREATE TABLE IF NOT EXISTS dl_places(id SERIAL PRIMARY KEY,name TEXT,cat TEXT,lat DOUBLE PRECISION,lng DOUBLE PRECISION,addr TEXT,phone TEXT,created BIGINT);
CREATE TABLE IF NOT EXISTS dl_suggestions(id SERIAL PRIMARY KEY,name TEXT,cat TEXT,lat DOUBLE PRECISION,lng DOUBLE PRECISION,note TEXT,device TEXT,status TEXT DEFAULT 'pending',created BIGINT);
CREATE TABLE IF NOT EXISTS dl_reports(id SERIAL PRIMARY KEY,type INTEGER,lat DOUBLE PRECISION,lng DOUBLE PRECISION,device TEXT,created BIGINT,confirmed BIGINT,"yes" INTEGER DEFAULT 0,"no" INTEGER DEFAULT 0,status TEXT DEFAULT 'active');
CREATE TABLE IF NOT EXISTS dl_votes(rid INTEGER,device TEXT,v INTEGER,PRIMARY KEY(rid,device));
CREATE TABLE IF NOT EXISTS dl_settings(k TEXT PRIMARY KEY,v TEXT);
CREATE INDEX IF NOT EXISTS ix_dl_r ON dl_reports(lat,lng);CREATE INDEX IF NOT EXISTS ix_dl_p ON dl_places(lat,lng);`);
const DEF={hide_threshold:6,ttl_hours:4,camera_days:30,confirm_radius:150};
const cfg=async()=>{const o={...DEF};(await Q('SELECT * FROM dl_settings')).forEach(r=>o[r.k]=+r.v);return o};
const PASS=process.env.ADMIN_PASSWORD;if(!PASS){console.error('حدّد ADMIN_PASSWORD');process.exit(1)}
const sessions=new Set(),hits=new Map();
const rl=(max,ms)=>(q,s,n)=>{const k=q.ip+q.path,now=Date.now(),h=(hits.get(k)||[]).filter(t=>now-t<ms);if(h.length>=max)return s.status(429).json({error:'many'});h.push(now);hits.set(k,h);n()};
setInterval(()=>hits.clear(),3600e3);
// المسافة بالمتر بين (lng1,lat1) و(lng2,lat2) — haversine
const dm=(lng1,lat1,lng2,lat2)=>{const r=Math.PI/180,x=(lng2-lng1)*r,y=(lat2-lat1)*r,h=Math.sin(y/2)**2+Math.cos(lat1*r)*Math.cos(lat2*r)*Math.sin(x/2)**2;return 12742e3*Math.asin(Math.sqrt(h))};
const num=(v,a,b)=>typeof v==='number'&&isFinite(v)&&v>=a&&v<=b;
const str=(v,n)=>String(v??'').trim().slice(0,n);
const id=v=>{const n=parseInt(v,10);return Number.isSafeInteger(n)?n:-1};
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'20kb'}));app.get('/config.js',(q,s)=>{s.type('js').set('Cache-Control','no-store').send('window.MAPBOX_TOKEN='+JSON.stringify(process.env.MAPBOX_TOKEN||'')+';')});app.use(express.static('public'));
app.get('/healthz',w(async(q,s)=>{await Q('SELECT 1');s.send('ok')}));
/* ---------- عام ---------- */
app.get('/api/config',w(async(q,s)=>{const c=await cfg();s.json({confirm_radius:c.confirm_radius})}));
app.get('/api/places',rl(120,60000),w(async(q,s)=>{const t=str(q.query.q,60);
 s.json(await Q('SELECT id,name,cat,lat,lng,addr,phone FROM dl_places WHERE name LIKE ? OR cat=? LIMIT 40',['%'+t+'%',t]))}));
/* ---------- أقرب الأماكن حسب القسم (OpenStreetMap عبر Overpass + أماكن الإدارة) ---------- */
const NEAR={
 'وقود':{t:['["amenity"="fuel"]'],n:'محطة وقود'},
 'شواحن':{t:['["amenity"="charging_station"]'],n:'شاحن سيارات'},
 'مواقف':{t:['["amenity"="parking"]'],n:'موقف سيارات'},
 'مطاعم':{t:['["amenity"~"^(restaurant|fast_food|cafe)$"]'],n:'مطعم'},
 'بقالة':{t:['["shop"~"^(supermarket|convenience|grocery|greengrocer|general)$"]'],n:'بقالة'},
 'مستشفيات':{t:['["amenity"~"^(hospital|clinic)$"]'],n:'مستشفى'},
 'تسوق':{t:['["shop"~"^(mall|department_store|clothes|shoes)$"]'],n:'متجر'},
 'بنوك':{t:['["amenity"~"^(bank|atm)$"]'],n:'بنك'},
 'مساجد':{t:['["amenity"="place_of_worship"]["religion"="muslim"]','["building"="mosque"]'],n:'مسجد'},
 'مواصلات':{t:['["amenity"="bus_station"]','["railway"="station"]','["public_transport"="station"]'],n:'محطة مواصلات'},
 'تعليم':{t:['["amenity"~"^(school|university|college|kindergarten)$"]'],n:'مؤسسة تعليمية'},
 'ترفيه':{t:['["leisure"~"^(park|garden|playground|amusement_arcade)$"]','["tourism"~"^(zoo|theme_park|attraction)$"]'],n:'ترفيه'}
};
const OVP=['https://overpass-api.de/api/interpreter','https://overpass.kumi.systems/api/interpreter'];
async function overpass(q){
 let err;
 for(const u of OVP){
  const c=new AbortController(),t=setTimeout(()=>c.abort(),9000);
  try{
   const r=await fetch(u,{method:'POST',body:'data='+encodeURIComponent(q),headers:{'Content-Type':'application/x-www-form-urlencoded','User-Agent':'Daleny/1.2'},signal:c.signal});
   if(!r.ok)throw new Error('overpass '+r.status);
   return (await r.json()).elements||[];
  }catch(e){err=e}finally{clearTimeout(t)}
 }
 throw err;
}
const nearCache=new Map(),inflight=new Map(),NEAR_TTL=6*3600e3;
// يجرّب 4 ثم 12 ثم 35 كم حتى يجد 8 أماكن على الأقل، والنتائج تُخزَّن لخلايا ~2 كم
async function osmNear(cat,lat,lng){
 const def=NEAR[cat],la=Math.round(lat*50)/50,ln=Math.round(lng*50)/50;let list=[];
 for(const r of [4000,12000,35000]){
  const key=cat+'|'+la+'|'+ln+'|'+r,hit=nearCache.get(key);
  if(hit&&Date.now()-hit.t<NEAR_TTL)list=hit.v;
  else{
   if(!inflight.has(key))inflight.set(key,(async()=>{
    const q='[out:json][timeout:10];('+def.t.map(t=>`nwr${t}(around:${r},${la},${ln});`).join('')+');out center 150;';
    const v=(await overpass(q)).map(e=>{const c=e.center||e,g=e.tags||{};return{name:str(g['name:ar']||g.name||g['name:en']||g.brand||def.n,80),addr:str(g['addr:street']||g['addr:full']||'',120),lat:c.lat,lng:c.lon}}).filter(p=>num(p.lat,-90,90)&&num(p.lng,-180,180));
    nearCache.set(key,{t:Date.now(),v});if(nearCache.size>500)nearCache.delete(nearCache.keys().next().value);return v})().finally(()=>inflight.delete(key)));
   list=await inflight.get(key);
  }
  if(list.length>=8)break;
 }
 return list;
}
app.get('/api/nearby',rl(60,60000),w(async(q,s)=>{
 const cat=str(q.query.cat,20),lat=+q.query.lat,lng=+q.query.lng;
 if(!NEAR[cat]||!num(lat,-90,90)||!num(lng,-180,180))return s.sendStatus(400);
 const own=(await Q('SELECT name,addr,lat,lng FROM dl_places WHERE cat=? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? LIMIT 60',[cat,lat-.4,lat+.4,lng-.4,lng+.4])).map(p=>({...p,own:1}));
 let osm=[];try{osm=await osmNear(cat,lat,lng)}catch(e){console.error('overpass',e.message)}
 const items=own.concat(osm).map(p=>({name:p.name,addr:p.addr||'',lat:p.lat,lng:p.lng,own:p.own||0,d:Math.round(dm(lng,lat,p.lng,p.lat))})).sort((a,b)=>a.d-b.d).slice(0,40);
 s.set('Cache-Control','public, max-age=120').json({items});
}));
app.get('/api/reports',w(async(q,s)=>{const b=String(q.query.bbox||'').split(',').map(Number);if(b.length!==4||b.some(isNaN))return s.status(400).json([]);
 const c=await cfg(),now=Date.now(),a=now-c.ttl_hours*3600e3,cam=now-c.camera_days*864e5;
 s.json(await Q(`SELECT id,type,lat,lng,created,"yes" AS yes,"no" AS no FROM dl_reports WHERE status='active' AND lng BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND ((type=4 AND confirmed>?) OR (type<>4 AND confirmed>?)) LIMIT 300`,[b[0],b[2],b[1],b[3],cam,a]))}));
app.post('/api/reports',rl(20,600000),w(async(q,s)=>{const{type,lat,lng,device}=q.body;
 if(!Number.isInteger(type)||type<0||type>9||!num(lat,-90,90)||!num(lng,-180,180)||!device)return s.sendStatus(400);
 const now=Date.now(),d=(await Q("SELECT * FROM dl_reports WHERE status='active' AND type=? AND confirmed>? AND abs(lat-?)<.002 AND abs(lng-?)<.002",[type,now-18e5,lat,lng])).find(r=>dm(lng,lat,r.lng,r.lat)<100);
 if(d){await Q('UPDATE dl_reports SET confirmed=?,"yes"="yes"+1 WHERE id=?',[now,d.id]);return s.json({id:d.id,merged:1})}
 s.json({id:(await one('INSERT INTO dl_reports(type,lat,lng,device,created,confirmed) VALUES(?,?,?,?,?,?) RETURNING id',[type,lat,lng,str(device,64),now,now])).id})}));
// تأكيد: يجب أن يكون المستخدم قرب موقع البلاغ
app.post('/api/reports/:id/vote',rl(60,60000),w(async(q,s)=>{const r=await one('SELECT * FROM dl_reports WHERE id=?',[id(q.params.id)]);if(!r)return s.sendStatus(404);
 const{v,device,lat,lng}=q.body,c=await cfg();if(!device||!num(lat,-90,90)||!num(lng,-180,180))return s.sendStatus(400);
 if(dm(lng,lat,r.lng,r.lat)>c.confirm_radius*1.5)return s.status(403).json({error:'far'});
 const ins=await Q('INSERT INTO dl_votes(rid,device,v) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING rid',[r.id,str(device,64),v?1:0]);
 if(!ins.length)return s.status(409).json({error:'voted'});
 if(v)await Q('UPDATE dl_reports SET "yes"="yes"+1,confirmed=? WHERE id=?',[Date.now(),r.id]);else await Q('UPDATE dl_reports SET "no"="no"+1 WHERE id=?',[r.id]);
 const n=await one('SELECT * FROM dl_reports WHERE id=?',[r.id]);
 if(n.no>=c.hide_threshold&&n.no>n.yes)await Q("UPDATE dl_reports SET status='hidden' WHERE id=?",[r.id]); // يختفي عند بلوغ الحد
 s.json({ok:1})}));
app.post('/api/suggestions',rl(10,3600e3),w(async(q,s)=>{const{name,cat,lat,lng,note,device}=q.body;
 if(!str(name,80)||!num(lat,-90,90)||!num(lng,-180,180))return s.sendStatus(400);
 await Q('INSERT INTO dl_suggestions(name,cat,lat,lng,note,device,created) VALUES(?,?,?,?,?,?,?)',[str(name,80),str(cat,30),lat,lng,str(note,300),str(device,64),Date.now()]);s.json({ok:1})}));
/* ---------- لوحة التحكم ---------- */
app.post('/api/admin/login',rl(8,600000),(q,s)=>{const a=Buffer.from(str(q.body.password,200)),b=Buffer.from(PASS);
 if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return s.sendStatus(401);const t=crypto.randomBytes(24).toString('hex');sessions.add(t);s.json({token:t})});
const ad=express.Router();app.use('/api/admin',ad);
ad.use((q,s,n)=>sessions.has((q.headers.authorization||'').slice(7))?n():s.sendStatus(401));
ad.get('/stats',w(async(q,s)=>s.json({places:(await one('SELECT count(*) n FROM dl_places')).n,pending:(await one("SELECT count(*) n FROM dl_suggestions WHERE status='pending'")).n,reports:(await one("SELECT count(*) n FROM dl_reports WHERE status='active'")).n})));
ad.get('/suggestions',w(async(q,s)=>s.json(await Q('SELECT * FROM dl_suggestions WHERE status=? ORDER BY id DESC LIMIT 200',[str(q.query.status||'pending',20)]))));
ad.post('/suggestions/:id/approve',w(async(q,s)=>{const x=await one('SELECT * FROM dl_suggestions WHERE id=?',[id(q.params.id)]);if(!x)return s.sendStatus(404);const b={...x,...q.body};
 await Q('INSERT INTO dl_places(name,cat,lat,lng,addr,phone,created) VALUES(?,?,?,?,?,?,?)',[str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),Date.now()]);
 await Q("UPDATE dl_suggestions SET status='approved' WHERE id=?",[x.id]);s.json({ok:1})}));
ad.post('/suggestions/:id/reject',w(async(q,s)=>{await Q("UPDATE dl_suggestions SET status='rejected' WHERE id=?",[id(q.params.id)]);s.json({ok:1})}));
ad.get('/places',w(async(q,s)=>s.json(await Q('SELECT * FROM dl_places WHERE name LIKE ? ORDER BY id DESC LIMIT 200',['%'+str(q.query.q,60)+'%']))));
ad.post('/places',w(async(q,s)=>{const b=q.body;if(!str(b.name,80)||!num(+b.lat,-90,90)||!num(+b.lng,-180,180))return s.sendStatus(400);
 s.json({id:(await one('INSERT INTO dl_places(name,cat,lat,lng,addr,phone,created) VALUES(?,?,?,?,?,?,?) RETURNING id',[str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),Date.now()])).id})}));
ad.put('/places/:id',w(async(q,s)=>{const b=q.body;await Q('UPDATE dl_places SET name=?,cat=?,lat=?,lng=?,addr=?,phone=? WHERE id=?',[str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),id(q.params.id)]);s.json({ok:1})}));
ad.delete('/places/:id',w(async(q,s)=>{await Q('DELETE FROM dl_places WHERE id=?',[id(q.params.id)]);s.json({ok:1})}));
ad.get('/reports',w(async(q,s)=>s.json(await Q('SELECT id,type,lat,lng,device,created,confirmed,"yes" AS yes,"no" AS no,status FROM dl_reports WHERE status=? ORDER BY id DESC LIMIT 200',[str(q.query.status||'active',20)]))));
ad.post('/reports/:id/:act',w(async(q,s)=>{const i=id(q.params.id);
 if(q.params.act==='hide')await Q("UPDATE dl_reports SET status='hidden' WHERE id=?",[i]);
 else if(q.params.act==='restore'){await Q(`UPDATE dl_reports SET status='active',"yes"=0,"no"=0,confirmed=? WHERE id=?`,[Date.now(),i]);await Q('DELETE FROM dl_votes WHERE rid=?',[i])}
 else if(q.params.act==='delete'){await Q('DELETE FROM dl_reports WHERE id=?',[i]);await Q('DELETE FROM dl_votes WHERE rid=?',[i])}
 s.json({ok:1})}));
ad.get('/settings',w(async(q,s)=>s.json(await cfg())));
ad.put('/settings',w(async(q,s)=>{for(const k in DEF){const v=+q.body[k];if(isFinite(v)&&v>=1)await Q('INSERT INTO dl_settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=EXCLUDED.v',[k,String(v)])}s.json(await cfg())}));
init().then(()=>app.listen(process.env.PORT||3000,()=>console.log('دليني تعمل'))).catch(e=>{console.error('DB init failed',e.message);process.exit(1)});
