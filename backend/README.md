# Pahadi Cup Café — Order Backend (Demo)

Website se seedha dine-in / pickup order lene ke liye chhota sa Node server.
Node 18+ chahiye. Ek hi dependency hai: `pg` (sirf database mode ke liye).

## Kaise chalta hai

1. Customer website (`index.html`) par order place karta hai.
2. Order `POST /api/orders` se is backend par aata hai. Server menu ke daam
   khud gin kar kul verify karta hai — customer ke bheje kul par bharosa nahi.
3. Cafe wala `cafe.html` panel kholta hai, apna PIN daalta hai, aur live
   order dekhta hai. Status: naya → ban raha hai → taiyaar → de diya
   (customer ka order PIN mila kar, "Payment mil gaya" tick ke saath).
4. **Paid + de diya order active kataar se apne aap hat kar "Ho gaye" mein**
   chala jata hai. Payment tick na ho toh order "Payment baki" bankar kataar
   mein rehta hai; panel se "Payment mil gaya" dabane par band hota hai.
   Radd order bhi Ho gaye mein jata hai, collection mein nahi gina jata.
5. Stats hamesha rehte hain (`GET /api/stats`): aaj ke order/collection, kul
   order/collection, radd ginati, ausat paid order, sabse zyada bikne wali
   cheez, pichhle 7 din ka order+collection. Din IST se gina jata hai,
   collection paid hone wale din mein judta hai.

## Pakka save — DATABASE_URL (Postgres)

`DATABASE_URL` set ho toh order Postgres mein save hote hain aur server
restart/redeploy par bhi bache rehte hain. Table (`orders`, `daily_stats`)
server khud bana deta hai. `DATABASE_URL` na ho toh memory mode chalta hai
(restart par order mit jayenge). `/api/health` mein `storage` saaf dikhta
hai: `database` ya `memory`. Database jud na paye toh health `ok:false` aur
order lena band (503) — jhootha save kabhi nahi hota.

### DATABASE_URL lagane ke kadam (parent ke liye)

1. Free Postgres banao — jaise Neon (neon.tech), Supabase, ya Render ka
   free Postgres. Wahan se **connection string** lo, aisi dikhegi:
   `postgresql://user:password@host/dbname?sslmode=require`
   (Ye string secret hai — chat/code mein kabhi mat likho, sirf env mein.)
2. Backend jahan deploy hai (Render) wahan **Environment** mein do variable
   rakho: `CAFE_PIN` (cafe panel wala PIN) aur `DATABASE_URL` (upar wali
   string). Phir redeploy karo — build command `npm install`, start
   command `npm start`, root directory `backend`.
3. Deploy ke baad `GET /api/health` kholo — `storage:"database"` aana
   chahiye. Phir ek test order place karke panel mein dekho, server restart
   karke dobara dekho — order aur stats bache rehne chahiye.
4. Dhyaan: free database ki apni seema hoti hai (jaise Render free Postgres
   kuch samay baad band ho sakta hai, Neon/Supabase free tier mein storage
   limit hai). Asal client par ye pehle check karke batana.

## Local chalana

```bash
cd backend
npm install
CAFE_PIN=apna-pin-chunein PORT=8080 npm start
# Database ke saath:
DATABASE_URL=postgresql://user:pass@localhost:5432/pahadi CAFE_PIN=apna-pin npm start
```

Phir `index.html` aur `cafe.html` dono mein `ORDER_API_URL` ko
`http://localhost:8080` karke test karein.

## Deploy karna (free hosting)

Render / Railway / Fly.io jaise kisi Node host par:

1. Ye `backend/` folder deploy karein, build `npm install`, start `npm start`.
2. Environment variable set karein: **`CAFE_PIN`** aur pakke save ke liye
   **`DATABASE_URL`** (upar ke kadam).
3. `PORT` host khud deta hai, server wahi padhta hai.
4. Deploy ke baad jo URL mile (jaise `https://...onrender.com`), use
   `index.html` aur `cafe.html` dono mein `ORDER_API_URL` mein bhar dein.

Dhyaan: free hosting par server so sakta hai — pehla order aane mein
thoda samay lag sakta hai. Website us haal mein saaf bata deti hai ki
order cafe tak nahi pahuncha, aur WhatsApp wala raasta backup rehta hai.

## API

| Raasta | Kaam | PIN |
|---|---|---|
| `GET /api/health` | Server zinda hai ya nahi, storage database/memory | nahi |
| `POST /api/orders` | Customer ka order (server kul gin kar verify karta hai) | nahi |
| `GET /api/orders` | Saare order, naye pehle (order PIN ismein kabhi nahi) | `X-Cafe-Pin` header |
| `GET /api/stats` | Aaj/kul order+collection, radd, ausat, top cheez, 7 din | `X-Cafe-Pin` header |
| `PATCH /api/orders/:id/status` | Status badlo; `de-diya` par `orderPin` + `paid` tick | `X-Cafe-Pin` header |
| `PATCH /api/orders/:id/payment` | Payment baki wale ka payment mila (`paid:true`) | `X-Cafe-Pin` header |
| `GET /api/orders/:id/status?pin=XXXX` | Customer apna status apne PIN se | order PIN |

- CORS sirf `https://soulsync300405-cyber.github.io` aur localhost ke liye hai.
- Ek IP se 5 minute mein 12 se zyada order roke jate hain (spam rokne ke liye).
- Delivery nahi hai — sirf `dinein` aur `pickup` order bante hain.
- Order PIN sirf order banne ke jawab (receipt) mein customer ko milta hai;
  panel ki list/stats/print mein kabhi nahi aata.

## Personal jaankari aur seemayein (sachhai)

- Ho gaye order (paid+de-diya ya radd) ki personal jaankari — naam, mobile,
  note — **30 din baad apne aap saaf** ho jati hai. Order, rakam aur stats
  bache rehte hain.
- Memory mode mein restart par sab mit jata hai; database mode mein nahi.
- Ek hi cafe ka demo hai; asal client par menu, PIN aur naam unke hisaab
  se badlega.
- Payment yahan online nahi hota — payment counter par hota hai, panel mein
  sirf "mil gaya" tick lagta hai.
