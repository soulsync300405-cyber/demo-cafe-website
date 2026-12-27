# Pahadi Cup Café — Order Backend (Demo)

Website se seedha dine-in / pickup order lene ke liye chhota sa Node server.
Koi dependency nahi hai — sirf Node 18+ chahiye.

## Kaise chalta hai

1. Customer website (`index.html`) par order place karta hai.
2. Order `POST /api/orders` se is backend par aata hai. Server menu ke daam
   khud gin kar kul verify karta hai — customer ke bheje kul par bharosa nahi.
3. Cafe wala `cafe.html` panel kholta hai, apna PIN daalta hai, aur live
   order dekhta hai. Status badal sakta hai: naya → ban raha hai → taiyaar →
   de diya (ya radd).

## Local chalana

```bash
cd backend
CAFE_PIN=apna-pin-chunein PORT=8080 npm start
```

Phir `index.html` aur `cafe.html` dono mein `ORDER_API_URL` ko
`http://localhost:8080` karke test karein.

## Deploy karna (free hosting)

Render / Railway / Fly.io jaise kisi Node host par:

1. Ye `backend/` folder deploy karein, start command: `npm start`
2. Environment variable set karein: **`CAFE_PIN`** = cafe wala PIN
   (PIN code mein kabhi mat likho — sirf env mein rakho)
3. `PORT` host khud deta hai, server wahi padhta hai.
4. Deploy ke baad jo URL mile (jaise `https://...onrender.com`), use
   `index.html` aur `cafe.html` dono mein `ORDER_API_URL` mein bhar dein.
   Tab tak website demo mode mein rehti hai (order usi device par save hota
   hai aur usi device par cafe panel mein dikhta hai).

Dhyaan: free hosting par server so sakta hai — pehla order aane mein
thoda samay lag sakta hai. Website us haal mein saaf bata deti hai ki
order cafe tak nahi pahuncha, aur WhatsApp wala raasta backup rehta hai.

## API

| Raasta | Kaam | PIN |
|---|---|---|
| `GET /api/health` | Server zinda hai ya nahi | nahi |
| `POST /api/orders` | Customer ka order (server kul gin kar verify karta hai) | nahi |
| `GET /api/orders` | Saare order, naye pehle | `X-Cafe-Pin` header |
| `PATCH /api/orders/:id/status` | Status badlo: `naya`, `ban-raha-hai`, `taiyaar`, `de-diya`, `radd` | `X-Cafe-Pin` header |

- CORS sirf `https://soulsync300405-cyber.github.io` aur localhost ke liye hai.
- Ek IP se 5 minute mein 12 se zyada order roke jate hain (spam rokne ke liye).
- Delivery nahi hai — sirf `dinein` aur `pickup` order bante hain.

## Seemayein (sachhai)

- **Orders memory mein hain.** Server restart / redeploy par purane order
  mit jayenge. Asal client ke liye database (jaise Postgres/Supabase)
  jodna hoga — tab order hamesha ke liye save rahenge.
- Ek hi cafe ka demo hai; asal client par menu, PIN aur naam unke hisaab
  se badlega.
- Payment yahan nahi hota — payment counter par hota hai.
