# Trubite

Scan the barcode on any packaged food and see what's really in it:

- **Health score out of 5**, with a breakdown of how it was worked out
- What to watch out for (sugar, salt, saturated fat, calories) and the good points (fibre, protein), each with a gauge
- Nutri-Score, NOVA processing group and Eco-Score
- Full nutrition facts per 100 g and per serving, with % daily value
- Ingredient list with allergens highlighted, plus "may contain" traces
- Every additive, with a plain-English name and a risk level
- Calories, sugar, fat, saturated fat, salt and protein at a glance, per 100 g or per serving
- **Healthier options**: for products scoring 3 or less, similar products from the same category with a better score
- **Compare two products** side by side, with the healthier one and the reasons it wins
- **Allergy alerts**: pick your allergies (and any other ingredients or a vegetarian/vegan diet) and get a clear warning when a scanned product contains them
- Vegetarian, vegan and palm-oil badges
- Recent scans saved on your phone, and viewable offline

Product data comes from [Open Food Facts](https://world.openfoodfacts.org), a free, open database of over 3 million products. No account or API key is needed.

## Install the Android app

1. On your Android phone, open **https://github.com/Ayush296/labelscan/releases/latest**
2. Tap **Trubite.apk** to download it
3. Open the downloaded file and tap **Install**. If Android asks, allow your browser to install apps ("Install unknown apps")

A new APK is built automatically every time code is pushed to `main`. Installing a newer one updates the app and keeps your scan history.

The same app also runs in a browser at https://ayush296.github.io/labelscan/

## How it works

| Part | What it uses |
|---|---|
| Android app | [Capacitor](https://capacitorjs.com) wraps the web app in a native Android app |
| Scanning on Android | Google ML Kit through [@capacitor-mlkit/barcode-scanning](https://github.com/capawesome-team/capacitor-mlkit) |
| Scanning in a browser | The browser's barcode detector, or [ZXing](https://github.com/zxing-js/library) where there is none |
| Product data | Open Food Facts API |

## How the health score works (`src/score.js`)

| Part | Rule |
|---|---|
| Nutrition | Nutri-Score grade A=5, B=4, C=3, D=2, E=1. Without an official grade it is estimated from the nutrition table. |
| Processing | NOVA 3 (processed): −0.25. NOVA 4 (ultra-processed): −0.75. |
| Additives | −0.5 for each high-concern additive (e.g. nitrites, titanium dioxide, aspartame), −0.25 for each moderate one (e.g. phosphates, carrageenan). At most −1.5 in total. |

The result is rounded to the nearest half point, between 0.5 and 5. Products without nutrition data get no score rather than a guess. The score is a general guide, not medical advice.

## Working on the code

You need Node.js 24 or newer.

```bash
npm install
```

```bash
npm run build
```

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. To build the Android app on your own computer you also need Android Studio:

```bash
npm run android
```

```bash
npx cap open android
```

| Path | What it is |
|---|---|
| `src/main.js` | Screens, scanning, product lookup and history |
| `src/score.js` | Health score rules (`npm test` checks them) |
| `src/allergens.js` | Allergy list and how products are checked against it |
| `src/alternatives.js` | Finds healthier products in the same category |
| `style.css`, `index.html` | Look and layout |
| `app.js` | Built from `src/` by `npm run build`. Do not edit by hand |
| `android/` | Native Android project |
| `.github/workflows/android.yml` | Builds the APK and publishes it as a release |

### About the signing key

`android/app/trubite.jks` signs the APK so that each new version installs over the last one. Its password is in `android/app/build.gradle`, so anyone with this repository can sign an APK as Trubite. That is fine for installing the app yourself. Before publishing on the Play Store, create a new private key and keep it out of the repository.
