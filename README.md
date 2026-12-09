# دليني (Daleny)

خادم Node.js: بلاغات الطريق + التأكيد + اقتراح الأماكن + لوحة تحكم المشرف.

## التشغيل
```bash
npm install
ADMIN_PASSWORD=كلمة_سر_قوية npm start
```
- الواجهة: `http://localhost:3000`
- لوحة التحكم: `http://localhost:3000/admin.html`

## المتغيرات
| المتغير | الوصف |
|---|---|
| `ADMIN_PASSWORD` | كلمة سر المشرف (مطلوبة) |
| `PORT` | المنفذ (الافتراضي 3000) |
| `DB` | مسار قاعدة SQLite (الافتراضي `darbouna.db`) |
| `MAPBOX_TOKEN` | مفتاح Mapbox العام (`pk.`) — يُقدَّم للواجهة عبر `/config.js` |
