# LabelScan

Scan the barcode on any packaged food with your phone's camera and see:

- Product name, brand, size and photo
- **Health score out of 5**, with a breakdown of how it was worked out
- Good and bad points at a glance (high sugar, high fibre, ultra-processed and so on)
- Nutri-Score, NOVA processing group and Eco-Score
- Nutrition facts per 100 g and per serving, with % daily value
- Full ingredient list with allergens highlighted, plus "may contain" traces
- Every additive, with a plain-English name and a concern level
- Vegan, vegetarian and palm-oil badges
- Recent scans saved on the phone

Product data comes from [Open Food Facts](https://world.openfoodfacts.org), a free, open database of over 3 million products. No API key or account needed.

## Put it on your phone

The camera only works when the app is served over **https**. The easiest free options:

**Netlify Drop (2 minutes, no account needed to try)**
1. Go to https://app.netlify.com/drop
2. Drag the whole `food-scanner` folder onto the page
3. Open the link it gives you on your phone

**GitHub Pages**
1. Create a new repository and upload the contents of this folder
2. Settings → Pages → deploy from the `main` branch, root folder
3. Open `https://<your-username>.github.io/<repo-name>/` on your phone

Then install it like an app:
- **Android (Chrome):** menu ⋮ → *Add to Home screen* / *Install app*
- **iPhone (Safari):** Share → *Add to Home Screen*

## Try it on your computer

```bash
cd food-scanner
python3 -m http.server 8000
```

Open http://localhost:8000. Browsers allow the camera on `localhost`, so a webcam works for testing.

## How the health score works (`score.js`)

| Part | Rule |
|---|---|
| Nutrition | Nutri-Score grade A=5, B=4, C=3, D=2, E=1. If the product has no official grade, it is estimated from the nutrition table (2017 Nutri-Score method). |
| Processing | NOVA 3 (processed): −0.25. NOVA 4 (ultra-processed): −0.75. |
| Additives | −0.5 for each high-concern additive (e.g. nitrites, titanium dioxide, aspartame, "Southampton" colours), −0.25 for each moderate one (e.g. phosphates, carrageenan, some emulsifiers and sweeteners). Capped at −1.5. |

The total is rounded to the nearest half point and kept between 0.5 and 5. If a product has no nutrition data, no score is given rather than a guess. Every rule and additive list is in `score.js`, so it is easy to change.

The score is a general guide, not medical advice.

## Files

| File | What it does |
|---|---|
| `index.html` | Page layout |
| `style.css` | Look and feel (light and dark mode) |
| `app.js` | Camera, barcode reading, product lookup, results screen, history |
| `score.js` | Health score rules |
| `vendor/zxing.min.js` | Barcode reader for phones without a built-in one (iPhone, Firefox). Apache 2.0 licence. |
| `sw.js`, `manifest.json`, `icons/` | Make it installable and let it open offline |

Android Chrome uses the phone's built-in barcode detector, which is fast. Other browsers use the bundled ZXing reader.
