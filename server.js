// دليني — الخادم: بلاغات + تأكيد + اقتراح أماكن + لوحة تحكم
// التشغيل: ADMIN_PASSWORD=كلمة_سر_قوية node server.js
const express=require('express'),Database=require('better-sqlite3'),crypto=require('crypto');
const db=new Database(process.env.DB||'darbouna.db');db.pragma('journal_mode=WAL');
db.exec(`CREATE TABLE IF NOT EXISTS places(id INTEGER PRIMARY KEY,name TEXT,cat TEXT,lat REAL,lng REAL,addr TEXT,phone TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS suggestions(id INTEGER PRIMARY KEY,name TEXT,cat TEXT,lat REAL,lng REAL,note TEXT,device TEXT,status TEXT DEFAULT 'pending',created INTEGER);
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY,type INTEGER,lat REAL,lng REAL,device TEXT,created INTEGER,confirmed INTEGER,yes INTEGER DEFAULT 0,no INTEGER DEFAULT 0,status TEXT DEFAULT 'active');
CREATE TABLE IF NOT EXISTS votes(rid INTEGER,device TEXT,v INTEGER,PRIMARY KEY(rid,device));
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
CREATE INDEX IF NOT EXISTS ix_r ON reports(lat,lng);CREATE INDEX IF NOT EXISTS ix_p ON places(lat,lng);`);
const DEF={hide_threshold:6,ttl_hours:4,camera_days:30,confirm_radius:150};
const cfg=()=>{const o={...DEF};db.prepare('SELECT * FROM settings').all().forEach(r=>o[r.k]=+r.v);return o};
const PASS=process.env.ADMIN_PASSWORD;if(!PASS){console.error('حدّد ADMIN_PASSWORD');process.exit(1)}
const sessions=new Set(),hits=new Map();
const rl=(max,ms)=>(q,s,n)=>{const k=q.ip+q.path,now=Date.now(),h=(hits.get(k)||[]).filter(t=>now-t<ms);if(h.length>=max)return s.status(429).json({error:'many'});h.push(now);hits.set(k,h);n()};
setInterval(()=>hits.clear(),3600e3);
const dm=(a,b,c,d)=>{const r=Math.PI/180,x=(c-a)*r,y=(d-b)*r,h=Math.sin(x/2)**2+Math.cos(a*r)*Math.cos(c*r)*Math.sin(y/2)**2;return 12742e3*Math.asin(Math.sqrt(h))};
const num=(v,a,b)=>typeof v==='number'&&isFinite(v)&&v>=a&&v<=b;
const str=(v,n)=>String(v??'').trim().slice(0,n);
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'20kb'}));app.get('/config.js',(q,s)=>{s.type('js').set('Cache-Control','no-store').send('window.MAPBOX_TOKEN='+JSON.stringify(process.env.MAPBOX_TOKEN||'')+';')});app.use(express.static('public'));
/* ---------- عام ---------- */
app.get('/api/config',(q,s)=>{const c=cfg();s.json({confirm_radius:c.confirm_radius})});
app.get('/api/places',rl(120,60000),(q,s)=>{const t=str(q.query.q,60);
 s.json(db.prepare('SELECT id,name,cat,lat,lng,addr,phone FROM places WHERE name LIKE ? OR cat=? LIMIT 40').all('%'+t+'%',t))});
app.get('/api/reports',(q,s)=>{const b=String(q.query.bbox||'').split(',').map(Number);if(b.length!==4||b.some(isNaN))return s.status(400).json([]);
 const c=cfg(),now=Date.now(),a=now-c.ttl_hours*3600e3,cam=now-c.camera_days*864e5;
 s.json(db.prepare("SELECT id,type,lat,lng,created,yes,no FROM reports WHERE status='active' AND lng BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND ((type=4 AND confirmed>?) OR (type<>4 AND confirmed>?)) LIMIT 300").all(b[0],b[2],b[1],b[3],cam,a))});
app.post('/api/reports',rl(20,600000),(q,s)=>{const{type,lat,lng,device}=q.body;
 if(!Number.isInteger(type)||type<0||type>9||!num(lat,-90,90)||!num(lng,-180,180)||!device)return s.sendStatus(400);
 const now=Date.now(),d=db.prepare("SELECT * FROM reports WHERE status='active' AND type=? AND confirmed>? AND abs(lat-?)<.002 AND abs(lng-?)<.002").all(type,now-18e5,lat,lng).find(r=>dm(lng,lat,r.lng,r.lat)<100);
 if(d){db.prepare('UPDATE reports SET confirmed=?,yes=yes+1 WHERE id=?').run(now,d.id);return s.json({id:d.id,merged:1})}
 s.json({id:db.prepare('INSERT INTO reports(type,lat,lng,device,created,confirmed) VALUES(?,?,?,?,?,?)').run(type,lat,lng,str(device,64),now,now).lastInsertRowid})});
// تأكيد: يجب أن يكون المستخدم قرب موقع البلاغ
app.post('/api/reports/:id/vote',rl(60,60000),(q,s)=>{const r=db.prepare('SELECT * FROM reports WHERE id=?').get(q.params.id);if(!r)return s.sendStatus(404);
 const{v,device,lat,lng}=q.body,c=cfg();if(!device||!num(lat,-90,90)||!num(lng,-180,180))return s.sendStatus(400);
 if(dm(lng,lat,r.lng,r.lat)>c.confirm_radius*1.5)return s.status(403).json({error:'far'});
 if(db.prepare('SELECT 1 FROM votes WHERE rid=? AND device=?').get(r.id,device))return s.status(409).json({error:'voted'});
 db.prepare('INSERT INTO votes VALUES(?,?,?)').run(r.id,str(device,64),v?1:0);
 if(v)db.prepare('UPDATE reports SET yes=yes+1,confirmed=? WHERE id=?').run(Date.now(),r.id);else db.prepare('UPDATE reports SET no=no+1 WHERE id=?').run(r.id);
 const n=db.prepare('SELECT * FROM reports WHERE id=?').get(r.id);
 if(n.no>=c.hide_threshold&&n.no>n.yes)db.prepare("UPDATE reports SET status='hidden' WHERE id=?").run(r.id); // يختفي عند بلوغ الحد
 s.json({ok:1})});
app.post('/api/suggestions',rl(10,3600e3),(q,s)=>{const{name,cat,lat,lng,note,device}=q.body;
 if(!str(name,80)||!num(lat,-90,90)||!num(lng,-180,180))return s.sendStatus(400);
 db.prepare('INSERT INTO suggestions(name,cat,lat,lng,note,device,created) VALUES(?,?,?,?,?,?,?)').run(str(name,80),str(cat,30),lat,lng,str(note,300),str(device,64),Date.now());s.json({ok:1})});
/* ---------- لوحة التحكم ---------- */
app.post('/api/admin/login',rl(8,600000),(q,s)=>{const a=Buffer.from(str(q.body.password,200)),b=Buffer.from(PASS);
 if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return s.sendStatus(401);const t=crypto.randomBytes(24).toString('hex');sessions.add(t);s.json({token:t})});
const ad=express.Router();app.use('/api/admin',ad);
ad.use((q,s,n)=>sessions.has((q.headers.authorization||'').slice(7))?n():s.sendStatus(401));
ad.get('/stats',(q,s)=>s.json({places:db.prepare('SELECT count(*) n FROM places').get().n,pending:db.prepare("SELECT count(*) n FROM suggestions WHERE status='pending'").get().n,reports:db.prepare("SELECT count(*) n FROM reports WHERE status='active'").get().n}));
ad.get('/suggestions',(q,s)=>s.json(db.prepare('SELECT * FROM suggestions WHERE status=? ORDER BY id DESC LIMIT 200').all(q.query.status||'pending')));
ad.post('/suggestions/:id/approve',(q,s)=>{const x=db.prepare('SELECT * FROM suggestions WHERE id=?').get(q.params.id);if(!x)return s.sendStatus(404);const b={...x,...q.body};
 db.prepare('INSERT INTO places(name,cat,lat,lng,addr,phone,created) VALUES(?,?,?,?,?,?,?)').run(str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),Date.now());
 db.prepare("UPDATE suggestions SET status='approved' WHERE id=?").run(x.id);s.json({ok:1})});
ad.post('/suggestions/:id/reject',(q,s)=>{db.prepare("UPDATE suggestions SET status='rejected' WHERE id=?").run(q.params.id);s.json({ok:1})});
ad.get('/places',(q,s)=>s.json(db.prepare('SELECT * FROM places WHERE name LIKE ? ORDER BY id DESC LIMIT 200').all('%'+str(q.query.q,60)+'%')));
ad.post('/places',(q,s)=>{const b=q.body;if(!str(b.name,80)||!num(+b.lat,-90,90)||!num(+b.lng,-180,180))return s.sendStatus(400);
 s.json({id:db.prepare('INSERT INTO places(name,cat,lat,lng,addr,phone,created) VALUES(?,?,?,?,?,?,?)').run(str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),Date.now()).lastInsertRowid})});
ad.put('/places/:id',(q,s)=>{const b=q.body;db.prepare('UPDATE places SET name=?,cat=?,lat=?,lng=?,addr=?,phone=? WHERE id=?').run(str(b.name,80),str(b.cat,30),+b.lat,+b.lng,str(b.addr,200),str(b.phone,30),q.params.id);s.json({ok:1})});
ad.delete('/places/:id',(q,s)=>{db.prepare('DELETE FROM places WHERE id=?').run(q.params.id);s.json({ok:1})});
ad.get('/reports',(q,s)=>s.json(db.prepare('SELECT * FROM reports WHERE status=? ORDER BY id DESC LIMIT 200').all(q.query.status||'active')));
ad.post('/reports/:id/:act',(q,s)=>{const i=q.params.id;
 if(q.params.act==='hide')db.prepare("UPDATE reports SET status='hidden' WHERE id=?").run(i);
 else if(q.params.act==='restore'){db.prepare("UPDATE reports SET status='active',yes=0,no=0,confirmed=? WHERE id=?").run(Date.now(),i);db.prepare('DELETE FROM votes WHERE rid=?').run(i)}
 else if(q.params.act==='delete'){db.prepare('DELETE FROM reports WHERE id=?').run(i);db.prepare('DELETE FROM votes WHERE rid=?').run(i)}
 s.json({ok:1})});
ad.get('/settings',(q,s)=>s.json(cfg()));
ad.put('/settings',(q,s)=>{for(const k in DEF){const v=+q.body[k];if(isFinite(v)&&v>=1)db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(k,String(v))}s.json(cfg())});
app.listen(process.env.PORT||3000,()=>console.log('دليني تعمل'));
