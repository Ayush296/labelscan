import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import Score from './score.js';
import { ADDITIVE_NAMES } from './additives.js';
import { icon } from './icons.js';

const NATIVE = Capacitor.isNativePlatform();
const API = 'https://world.openfoodfacts.org/api/v2/product/';
const FIELDS = [
  'code', 'product_name', 'product_name_en', 'generic_name', 'brands', 'quantity', 'serving_size',
  'image_front_url', 'image_front_small_url', 'categories_tags', 'categories', 'labels', 'origins',
  'countries', 'stores', 'ingredients_text', 'ingredients_text_en', 'allergens_tags', 'traces_tags',
  'additives_tags', 'nutriments', 'nutriscore_grade', 'nutrition_grades', 'nova_group',
  'ecoscore_grade', 'nutrient_levels', 'ingredients_analysis_tags',
].join(',');

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tagName = (t) => String(t).replace(/^[a-z]{2}:/, '').replace(/-/g, ' ');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const haptic = () => (NATIVE ? Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {}) : navigator.vibrate?.(50));

// ---------------- Barcodes ----------------
function validEAN(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const d = code.split('').map(Number);
  const check = d.pop();
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}
// Short UPC-E codes are expanded to the full UPC-A number the database uses.
function upcEtoA(c) {
  const [ns, a, b, d, e, f, g, chk] = c.split('');
  const body = g <= '2' ? a + b + g + '0000' + d + e + f
    : g === '3' ? a + b + d + '00000' + e + f
    : g === '4' ? a + b + d + e + '00000' + f
    : a + b + d + e + f + '0000' + g;
  return ns + body + chk;
}
function norm(c) {
  c = String(c).replace(/\D/g, '');
  if (c.length === 8 && !validEAN(c) && /^[01]/.test(c)) {
    const a = upcEtoA(c);
    if (validEAN(a)) return a;
  }
  return c;
}

// ---------------- Scanner ----------------
const scanner = $('#scanner');
const video = $('#video');
let scanning = false;
let stream = null;
let detector = null;
let nativeListener = null;

async function getDetector() {
  if (!('BarcodeDetector' in window)) return null;
  try {
    const ok = await window.BarcodeDetector.getSupportedFormats();
    const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter((f) => ok.includes(f));
    return want.length ? new window.BarcodeDetector({ formats: want }) : null;
  } catch { return null; }
}

// ZXing fallback for browsers without a built-in detector.
let zxCore = null;
const grab = document.createElement('canvas');
const gctx = grab.getContext('2d', { willReadFrequently: true });
function zxDecode(source, w, h) {
  const ZX = window.ZXing;
  if (!ZX) return null;
  if (!zxCore) {
    const F = ZX.BarcodeFormat;
    const hints = new Map();
    hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E]);
    hints.set(ZX.DecodeHintType.TRY_HARDER, true);
    zxCore = new ZX.MultiFormatReader();
    zxCore.setHints(hints);
  }
  const k = Math.min(1, 1280 / Math.max(w, h));
  grab.width = Math.round(w * k);
  grab.height = Math.round(h * k);
  gctx.drawImage(source, 0, 0, grab.width, grab.height);
  try {
    const lum = new ZX.HTMLCanvasElementLuminanceSource(grab);
    return zxCore.decodeWithState(new ZX.BinaryBitmap(new ZX.HybridBinarizer(lum))).getText();
  } catch { return null; }
}

async function openScanner() {
  if (scanning) return;
  $('#scan-hint').textContent = 'Line up the barcode inside the frame';
  if (NATIVE) return openNativeScanner();
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('The camera needs a secure (https) page. Type the number or use a photo instead.');
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Camera access was refused. Allow it in your browser settings.' : 'Could not open the camera.');
    return;
  }
  scanner.hidden = false;
  video.srcObject = stream;
  await video.play().catch(() => {});
  scanning = true;
  const track = stream.getVideoTracks()[0];
  setupTorch(!!track?.getCapabilities?.().torch, async (on) => track.applyConstraints({ advanced: [{ torch: on }] }));
  detector = detector || (await getDetector());
  webLoop();
}

async function webLoop() {
  if (!scanning) return;
  if (video.readyState >= 2 && video.videoWidth) {
    let code = null;
    if (detector) {
      try { code = (await detector.detect(video)).map((b) => norm(b.rawValue)).find(validEAN) || null; } catch {}
    } else {
      const raw = zxDecode(video, video.videoWidth, video.videoHeight);
      if (raw && validEAN(norm(raw))) code = norm(raw);
    }
    if (code && scanning) return found(code);
  }
  setTimeout(webLoop, detector ? 120 : 180);
}

async function openNativeScanner() {
  try {
    let perm = await BarcodeScanner.checkPermissions();
    if (perm.camera !== 'granted' && perm.camera !== 'limited') perm = await BarcodeScanner.requestPermissions();
    if (perm.camera !== 'granted' && perm.camera !== 'limited') {
      toast('Trubite needs the camera to scan. You can allow it in Settings → Apps → Trubite → Permissions.');
      return;
    }
    document.documentElement.classList.add('cam-native');
    scanner.hidden = false;
    scanning = true;
    nativeListener = await BarcodeScanner.addListener('barcodesScanned', (e) => {
      const code = (e.barcodes || []).map((b) => norm(b.rawValue)).find(validEAN);
      if (code && scanning) found(code);
    });
    await BarcodeScanner.startScan({ formats: [BarcodeFormat.Ean13, BarcodeFormat.Ean8, BarcodeFormat.UpcA, BarcodeFormat.UpcE] });
    const { available } = await BarcodeScanner.isTorchAvailable().catch(() => ({ available: false }));
    setupTorch(available, () => BarcodeScanner.toggleTorch());
  } catch (err) {
    await closeScanner();
    toast('Could not start the camera. Try typing the number instead.');
  }
}

function setupTorch(available, toggle) {
  const b = $('#torch');
  b.hidden = !available;
  b.classList.remove('on');
  b.innerHTML = icon('flashlight');
  b.onclick = async () => {
    const on = !b.classList.contains('on');
    try { await toggle(on); b.classList.toggle('on', on); b.innerHTML = icon(on ? 'flashlight-off' : 'flashlight'); } catch {}
  };
}

async function closeScanner() {
  scanning = false;
  scanner.hidden = true;
  if (NATIVE) {
    try { await nativeListener?.remove(); } catch {}
    nativeListener = null;
    try { await BarcodeScanner.stopScan(); } catch {}
    document.documentElement.classList.remove('cam-native');
  } else {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }
}

async function found(code) {
  if (!scanning) return;
  haptic();
  await closeScanner();
  lookup(code);
}

// ---------------- Photo & typed number ----------------
$('#photo').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let code = null;
  try {
    const img = await createImageBitmap(file);
    detector = detector || (await getDetector());
    if (detector) code = (await detector.detect(img).catch(() => [])).map((b) => norm(b.rawValue)).find(validEAN) || null;
    if (!code) {
      const raw = zxDecode(img, img.width, img.height);
      if (raw && validEAN(norm(raw))) code = norm(raw);
    }
  } catch {}
  if (code) { haptic(); lookup(code); }
  else toast('No barcode found in that photo. Try a closer, sharper photo of the barcode.');
});

const sheet = $('#sheet');
function openSheet() {
  sheet.hidden = false;
  setTimeout(() => $('#code').focus(), 150);
}
function closeSheet() { sheet.hidden = true; $('#code').blur(); }
sheet.addEventListener('click', (e) => { if (e.target.dataset.close != null) closeSheet(); });
$('#manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = norm($('#code').value);
  if (code.length < 8) return toast('Barcodes are 8 to 14 digits long.');
  closeSheet();
  lookup(code);
});

// ---------------- Lookup ----------------
const cache = new Map();
let busy = false;
async function lookup(code) {
  if (busy) return;
  busy = true;
  $('#loading').hidden = false;
  try {
    let data = cache.get(code);
    if (!data) {
      const res = await fetch(`${API}${encodeURIComponent(code)}.json?fields=${FIELDS}`);
      if (res.status === 404) data = { status: 0 };
      else if (!res.ok) throw new Error('HTTP ' + res.status);
      else data = await res.json();
      if (data.status === 1) cache.set(code, data);
    }
    if (data.status !== 1 || !data.product) return showNotFound(code);
    const p = data.product;
    p.code = p.code || code;
    const s = Score.healthScore(p);
    saveHistory({ code, name: productName(p), brand: p.brands || '', score: s.score, img: p.image_front_small_url || '' });
    showProduct(p, s);
  } catch {
    toast(navigator.onLine === false ? 'You’re offline. Connect to the internet to look up products.' : 'Couldn’t reach the food database. Please try again.');
  } finally {
    busy = false;
    $('#loading').hidden = true;
  }
}
const productName = (p) => p.product_name || p.product_name_en || p.generic_name || 'Unnamed product';

// ---------------- Navigation ----------------
const home = $('#home');
const prod = $('#product');
function showScreen(name) {
  home.hidden = name !== 'home';
  prod.hidden = name !== 'product';
  window.scrollTo(0, 0);
  if (name === 'home') renderHistory();
  if (!NATIVE) {
    if (name === 'product' && location.hash !== '#product') history.pushState(null, '', '#product');
  }
}
function goHome() {
  if (!NATIVE && location.hash === '#product') history.back();
  else showScreen('home');
}
window.addEventListener('popstate', () => { if (location.hash !== '#product') showScreen('home'); });

// ---------------- Product screen ----------------
const scoreColor = (s) => s == null ? 'var(--muted)' : s >= 4.5 ? 'var(--s5)' : s >= 3.5 ? 'var(--s4)' : s >= 2.5 ? 'var(--s3)' : s >= 1.5 ? 'var(--s2)' : 'var(--s1)';

function gauge(score, color) {
  const cx = 66, cy = 66, r = 54, start = 135, sweep = 270, segs = 5, gap = 7;
  const pt = (a) => [cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)];
  const arc = (a0, a1) => {
    const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const per = sweep / segs;
  let out = '';
  for (let i = 0; i < segs; i++) {
    const a0 = start + i * per + gap / 2, a1 = start + (i + 1) * per - gap / 2;
    out += `<path d="${arc(a0, a1)}" stroke="var(--card2)" />`;
    const fill = score == null ? 0 : Math.max(0, Math.min(1, score - i));
    if (fill > 0) out += `<path d="${arc(a0, a0 + (a1 - a0) * fill)}" stroke="${color}" />`;
  }
  return `<div class="gauge"><svg viewBox="0 0 132 132" fill="none" stroke-width="12" stroke-linecap="round">${out}</svg>
    <div class="num"><b>${score == null ? '?' : score}</b><span>out of 5</span></div></div>`;
}

// Per-100 g thresholds (UK traffic-light values; drinks use their own)
const NUTRIENTS = [
  { key: 'energy-kcal', label: 'Calories', unit: 'kcal', ic: 'flame', bad: true, food: [160, 360], drink: [20, 50], words: ['Low calorie', 'Moderate calories', 'High calorie'] },
  { key: 'sugars', label: 'Sugar', unit: 'g', ic: 'candy', bad: true, food: [5, 22.5], drink: [2.5, 11.25], words: ['Low sugar', 'Some sugar', 'Too sweet'] },
  { key: 'saturated-fat', label: 'Saturated fat', unit: 'g', ic: 'droplet', bad: true, food: [1.5, 5], drink: [0.75, 2.5], words: ['Low saturated fat', 'Some saturated fat', 'High saturated fat'] },
  { key: 'fat', label: 'Fat', unit: 'g', ic: 'droplet', bad: true, food: [3, 17.5], drink: [1.5, 8.75], words: ['Low fat', 'Moderate fat', 'High fat'] },
  { key: 'salt', label: 'Salt', unit: 'g', ic: 'circle-alert', bad: true, food: [0.3, 1.5], drink: [0.3, 0.75], words: ['Low salt', 'Some salt', 'Too salty'] },
  { key: 'fiber', label: 'Fibre', unit: 'g', ic: 'wheat', bad: false, food: [3, 6], drink: [3, 6], words: ['Little fibre', 'Some fibre', 'High in fibre'] },
  { key: 'proteins', label: 'Protein', unit: 'g', ic: 'beef', bad: false, food: [8, 12], drink: [3, 6], words: ['Little protein', 'Some protein', 'High in protein'] },
];

function isDrink(p) {
  const c = p.categories_tags || [];
  return c.includes('en:beverages') && !c.includes('en:dairies');
}
const num = (v) => (v == null || v === '' || isNaN(+v) ? null : +v);
function fmt(v, unit) {
  if (v == null) return '–';
  let n = +v;
  if (unit === 'mg') n *= 1000;
  const r = n >= 100 ? Math.round(n) : n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  return r + (unit === 'kcal' ? ' kcal' : ' ' + unit);
}

function nutrientRows(p) {
  const n = p.nutriments || {};
  const drink = isDrink(p);
  const bad = [], good = [];
  for (const d of NUTRIENTS) {
    let v = num(n[d.key + '_100g']);
    if (d.key === 'energy-kcal' && v == null && num(n['energy-kj_100g']) != null) v = n['energy-kj_100g'] / 4.184;
    if (v == null) continue;
    const [lo, hi] = drink ? d.drink : d.food;
    const lvl = v <= lo ? 0 : v <= hi ? 1 : 2;
    if (!d.bad && lvl === 0) continue; // not worth listing "little fibre"
    const tone = d.bad ? ['good', 'warn', 'bad'][lvl] : ['warn', 'good', 'good'][lvl];
    const max = hi * 1.6;
    const pos = Math.min(100, (v / max) * 100);
    const zones = d.bad
      ? [['m-good', lo], ['m-warn', hi - lo], ['m-bad', max - hi]]
      : [['m-warn', lo], ['m-good', hi - lo], ['m-good', max - hi]];
    const row = `<li style="--c:var(--${tone})">
        <span class="ico">${icon(d.ic)}</span>
        <span><b>${d.label}</b><small>${d.words[lvl]}</small></span>
        <span class="val">${fmt(v, d.unit)}<i></i></span>
        <span class="meter">${zones.map(([c, w]) => `<span class="${c}" style="flex:${w}"></span>`).join('')}<em style="left:${pos}%"></em></span>
      </li>`;
    (tone === 'good' ? good : bad).push([lvl, row]);
  }
  bad.sort((a, b) => b[0] - a[0]);
  return { bad: bad.map((x) => x[1]).join(''), good: good.map((x) => x[1]).join('') };
}

function breakdown(s) {
  const ic = { nutrition: 'leaf', processing: 'factory', additives: 'flask-conical' };
  return s.parts.map((pt) => {
    let val, tone;
    if (pt.key === 'nutrition') {
      val = pt.value == null ? '–' : `${pt.value} / 5`;
      tone = pt.value == null ? '' : pt.value >= 4 ? 'good' : pt.value >= 3 ? 'warn' : 'bad';
    } else {
      val = pt.adj === 0 ? '0' : String(pt.adj).replace(/^-0\./, '−0.').replace(/^-/, '−');
      tone = pt.adj === 0 ? 'good' : pt.adj > -0.5 ? 'warn' : 'bad';
    }
    return `<li><span class="ico">${icon(ic[pt.key])}</span><span><b>${pt.label}</b><small>${esc(pt.text)}</small></span><span class="val adj ${tone}">${val}</span></li>`;
  }).join('');
}

function strip(values, current, colors) {
  const cur = String(current ?? '').toLowerCase();
  const known = values.includes(cur);
  return `<div class="strip ${known ? '' : 'unknown'}">${values.map((v, i) =>
    `<span class="${v === cur ? 'on' : ''}" style="background:${colors[i]}">${v.toUpperCase()}</span>`).join('')}</div>`;
}

function dietChips(p) {
  const ia = p.ingredients_analysis_tags || [];
  const out = [];
  const pick = (yes, no, maybe, label) => {
    if (ia.includes(yes)) out.push(['good', label]);
    else if (ia.includes(no)) out.push(['bad', 'Not ' + label.toLowerCase()]);
    else if (ia.includes(maybe)) out.push(['warn', 'Maybe ' + label.toLowerCase()]);
  };
  pick('en:vegetarian', 'en:non-vegetarian', 'en:maybe-vegetarian', 'Vegetarian');
  pick('en:vegan', 'en:non-vegan', 'en:maybe-vegan', 'Vegan');
  if (ia.includes('en:palm-oil')) out.push(['bad', 'Palm oil']);
  else if (ia.includes('en:palm-oil-free')) out.push(['good', 'No palm oil']);
  return out.map(([c, t]) => `<span class="chip ${c}">${esc(t)}</span>`).join('');
}

function nutritionTable(p) {
  const n = p.nutriments || {};
  const rows = [
    ['Energy', 'energy-kcal', 'kcal', 'big', 2000], ['Fat', 'fat', 'g', '', 70], ['Saturated fat', 'saturated-fat', 'g', 'sub', 20],
    ['Trans fat', 'trans-fat', 'g', 'sub'], ['Carbohydrate', 'carbohydrates', 'g', '', 260], ['Sugars', 'sugars', 'g', 'sub', 90],
    ['Added sugars', 'added-sugars', 'g', 'sub', 50], ['Fibre', 'fiber', 'g', '', 30], ['Protein', 'proteins', 'g', '', 50],
    ['Salt', 'salt', 'g', '', 6], ['Sodium', 'sodium', 'mg', 'sub', 2.4], ['Cholesterol', 'cholesterol', 'mg', '', 0.3],
    ['Calcium', 'calcium', 'mg', ''], ['Iron', 'iron', 'mg', ''], ['Potassium', 'potassium', 'mg', ''], ['Caffeine', 'caffeine', 'mg', ''],
  ];
  const hasServ = rows.some(([, k]) => n[k + '_serving'] != null);
  const body = rows.map(([label, k, unit, cls, dv]) => {
    let a = num(n[k + '_100g']);
    const b = num(n[k + '_serving']);
    if (k === 'energy-kcal' && a == null && num(n['energy-kj_100g']) != null) a = n['energy-kj_100g'] / 4.184;
    if (a == null && b == null) return '';
    const pct = dv && b != null ? Math.round((b / dv) * 100) + '%' : '';
    return `<tr class="${cls}"><th scope="row">${label}</th><td>${fmt(a, unit)}</td>${hasServ ? `<td>${b == null ? '–' : fmt(b, unit)}</td><td>${pct}</td>` : ''}</tr>`;
  }).join('');
  if (!body) return '<p class="muted">No nutrition information on file for this product.</p>';
  return `<table class="nt"><thead><tr><th></th><th>100 g</th>${hasServ ? '<th>Serving</th><th>%DV</th>' : ''}</tr></thead><tbody>${body}</tbody></table>
    ${p.serving_size ? `<p class="note">One serving is ${esc(p.serving_size)}.${hasServ ? ' %DV is the share of an adult’s daily value (2,000 kcal diet).' : ''}</p>` : ''}`;
}

function ingredients(p) {
  const txt = p.ingredients_text_en || p.ingredients_text || '';
  const allergens = (p.allergens_tags || []).map(tagName);
  const traces = (p.traces_tags || []).map(tagName);
  return `<section class="card"><h2>Ingredients</h2>
      ${txt ? `<p class="ing">${esc(txt).replace(/_([^_]+)_/g, '<b>$1</b>')}</p>` : '<p class="muted">No ingredient list on file for this product.</p>'}
    </section>
    <section class="card"><h2>Allergens</h2>
      <h3>Contains</h3>
      <div class="chips">${allergens.length ? allergens.map((a) => `<span class="chip bad">${esc(cap(a))}</span>`).join('') : '<span class="muted">None declared</span>'}</div>
      ${traces.length ? `<h3>May contain traces of</h3><div class="chips">${traces.map((a) => `<span class="chip warn">${esc(cap(a))}</span>`).join('')}</div>` : ''}
    </section>
    <section class="card"><h2>Additives</h2>${additives(p)}</section>`;
}

function additives(p) {
  const tags = p.additives_tags || [];
  if (!tags.length) return '<p class="muted">No additives listed.</p>';
  return `<ul class="adds">${tags.map((t) => {
    const code = Score.additiveCode(t);
    const c = Score.additiveConcern(t);
    const name = ADDITIVE_NAMES[code.replace(/[^a-z0-9]/g, '')] || 'Food additive';
    const [tone, word] = c.level === 'high' ? ['bad', 'High risk'] : c.level === 'moderate' ? ['warn', 'Moderate'] : ['good', 'Low risk'];
    return `<li><span class="code">${esc(code.replace(/^e/, 'E'))}</span><span>${esc(name)}${c.why ? `<small>${esc(c.why)}</small>` : ''}</span><span class="chip ${tone}">${word}</span></li>`;
  }).join('')}</ul>`;
}

function details(p) {
  const cats = (p.categories || '').split(',').map((c) => c.trim()).filter(Boolean).slice(-3).join(', ');
  const items = [['Category', cats], ['Labels', p.labels], ['Origin of ingredients', p.origins], ['Sold in', p.countries], ['Stores', p.stores], ['Barcode', p.code]].filter(([, v]) => v);
  return `<section class="card"><h2>Details</h2><dl class="more">${items.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></section>`;
}

function showProduct(p, s) {
  const name = productName(p);
  const meta = [p.brands, p.quantity].filter(Boolean).join(' · ');
  const color = scoreColor(s.score);
  const nr = nutrientRows(p);
  const scoreText = s.score == null
    ? 'There isn’t enough nutrition data for this product to score it.'
    : 'Based on nutrition, how processed it is and its additives.';
  const nutriColors = ['#038141', '#85bb2f', '#fecb02', '#ee8100', '#e63e11'];

  const overview = `
    ${nr.bad ? `<section class="card"><h2>Watch out for</h2><ul class="rows">${nr.bad}</ul></section>` : ''}
    ${nr.good ? `<section class="card"><h2>Good points</h2><ul class="rows">${nr.good}</ul></section>` : ''}
    <section class="card"><h2>Why this score</h2><ul class="rows">${breakdown(s)}</ul>
      <p class="how">Starts from the Nutri-Score grade (A = 5 … E = 1), then loses up to 0.75 for ultra-processing and up to 1.5 for additives of concern.</p></section>
    <section class="card ratings">
      <div class="rating"><b>Nutri-Score</b>${strip(['a', 'b', 'c', 'd', 'e'], p.nutriscore_grade, nutriColors)}</div>
      <div class="rating"><b>Processing (NOVA group)</b>${strip(['1', '2', '3', '4'], p.nova_group, ['#038141', '#fecb02', '#ee8100', '#e63e11'])}</div>
      <div class="rating"><b>Eco-Score</b>${strip(['a', 'b', 'c', 'd', 'e'], p.ecoscore_grade, nutriColors)}</div>
    </section>
    ${details(p)}`;

  prod.innerHTML = `
    <div class="p-top" id="p-top">
      <button class="round" id="back" type="button" aria-label="Back">${icon('arrow-left')}</button>
      <b>${esc(name)}</b>
    </div>
    <section class="p-head">
      <div class="p-img">${p.image_front_url ? `<img src="${esc(p.image_front_url)}" alt="">` : icon('package')}</div>
      <div>
        <h1>${esc(name)}</h1>
        ${meta ? `<p class="muted">${esc(meta)}</p>` : ''}
        <div class="chips">${dietChips(p)}</div>
      </div>
    </section>
    <section class="score-card" style="--c:${color}">
      ${gauge(s.score, color)}
      <div><p class="verdict">${esc(s.verdict)}</p><p class="muted">${scoreText}</p></div>
    </section>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="ov">Overview</button>
      <button role="tab" aria-selected="false" data-tab="nu">Nutrition</button>
      <button role="tab" aria-selected="false" data-tab="in">Ingredients</button>
    </div>
    <div class="panel" data-panel="ov">${overview}</div>
    <div class="panel" data-panel="nu" hidden><section class="card"><h2>Nutrition facts</h2>${nutritionTable(p)}</section></div>
    <div class="panel" data-panel="in" hidden>${ingredients(p)}</div>
    <p class="source">Data from <a href="https://world.openfoodfacts.org/product/${encodeURIComponent(p.code)}" target="_blank" rel="noopener">Open Food Facts</a>, a free database built by volunteers. Always check the pack, especially for allergies. The score is a general guide, not medical advice.</p>`;

  $('#back').onclick = goHome;
  prod.querySelector('.tabs').onclick = (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    prod.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    prod.querySelectorAll('[data-panel]').forEach((x) => (x.hidden = x.dataset.panel !== b.dataset.tab));
    const t = prod.querySelector('.tabs');
    if (window.scrollY > t.offsetTop) window.scrollTo({ top: t.offsetTop - 80 });
  };
  showScreen('product');
}

function showNotFound(code) {
  prod.innerHTML = `
    <div class="p-top"><button class="round" id="back" type="button" aria-label="Back">${icon('arrow-left')}</button></div>
    <section class="nf">
      <div class="big-ic">${icon('search')}</div>
      <h1>Product not found</h1>
      <p>Barcode ${esc(code)} isn’t in Open Food Facts yet. You can add it with a few photos of the pack, and it will work for everyone after that.</p>
      <a class="btn btn-primary" href="https://world.openfoodfacts.org/cgi/product.pl?type=add&code=${encodeURIComponent(code)}" target="_blank" rel="noopener">Add this product</a>
      <button class="btn text-btn" id="again" type="button">Scan something else</button>
    </section>`;
  $('#back').onclick = goHome;
  $('#again').onclick = () => { goHome(); openScanner(); };
  showScreen('product');
}

window.addEventListener('scroll', () => {
  const t = $('#p-top');
  if (t) t.classList.toggle('scrolled', window.scrollY > 120);
}, { passive: true });

// ---------------- History ----------------
const HKEY = 'trubite.history.v1';
function readHistory() {
  try {
    // Keep scans saved under the app's earlier name
    const old = localStorage.getItem('labelscan.history.v1');
    if (old && !localStorage.getItem(HKEY)) localStorage.setItem(HKEY, old);
    if (old) localStorage.removeItem('labelscan.history.v1');
    return JSON.parse(localStorage.getItem(HKEY)) || [];
  } catch { return []; }
}
function saveHistory(item) {
  const h = readHistory().filter((x) => x.code !== item.code);
  h.unshift({ ...item, at: Date.now() });
  try { localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 40))); } catch {}
}
function renderHistory() {
  const h = readHistory();
  $('#history-empty').hidden = h.length > 0;
  $('#clear').hidden = !h.length;
  $('#history').innerHTML = h.map((x) => `
    <li><button class="item" data-code="${esc(x.code)}" type="button">
      ${x.img ? `<img class="thumb" src="${esc(x.img)}" alt="">` : `<span class="thumb">${icon('package')}</span>`}
      <span><b>${esc(x.name)}</b><small>${esc(x.brand || 'Barcode ' + x.code)}</small></span>
      <span class="pill" style="--c:${scoreColor(x.score)}"><i></i>${x.score == null ? '?' : x.score}</span>
    </button></li>`).join('');
}
$('#history').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (b) lookup(b.dataset.code);
});
$('#clear').addEventListener('click', () => { try { localStorage.removeItem(HKEY); } catch {} renderHistory(); });

// ---------------- Misc ----------------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4200);
}

$('#scan-btn').addEventListener('click', openScanner);
$('#type-btn').addEventListener('click', openSheet);
$('#scan-close').addEventListener('click', closeScanner);
$('#scan-type').addEventListener('click', async () => { await closeScanner(); openSheet(); });
$('#scan-close').innerHTML = icon('x');
$('#ic-type').innerHTML = icon('keyboard');
$('#ic-photo').innerHTML = icon('image');
document.addEventListener('visibilitychange', () => { if (document.hidden && scanning && !NATIVE) closeScanner(); });

if (NATIVE) {
  SystemBars.setStyle({ style: SystemBarsStyle.Default }).catch(() => {});
  // Android back button: close whatever is on top, otherwise leave the app.
  App.addListener('backButton', () => {
    if (!sheet.hidden) closeSheet();
    else if (scanning) closeScanner();
    else if (!prod.hidden) showScreen('home');
    else App.exitApp();
  });
} else {
  if (location.hash === '#product') history.replaceState(null, '', location.pathname);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
renderHistory();
