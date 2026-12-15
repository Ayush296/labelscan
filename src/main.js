import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import Score from './score.js';
import { ADDITIVE_NAMES } from './additives.js';
import { ALLERGENS, loadProfile, saveProfile, profileIsSet, checkProduct } from './allergens.js';
import { findAlternatives } from './alternatives.js';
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
const num = (v) => (v == null || v === '' || isNaN(+v) ? null : +v);
const haptic = () => (NATIVE ? Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {}) : navigator.vibrate?.(50));
const hapticWarn = () => (NATIVE ? Haptics.notification({ type: NotificationType.Warning }).catch(() => {}) : navigator.vibrate?.([80, 60, 80]));
const productName = (p) => p.product_name || p.product_name_en || p.generic_name || 'Unnamed product';

// ================= Barcodes =================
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

// ================= Scanner =================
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
  $('#scan-hint').textContent = picking ? pickHint() : 'Line up the barcode inside the frame';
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
  } catch {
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
  handleCode(code);
}

// A barcode from the camera, a photo or typing goes to the comparison when one is being set up.
function handleCode(code) {
  if (picking) return addToCompare(code);
  openProduct(code);
}

// ================= Photo & typed number =================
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
  if (code) { haptic(); handleCode(code); }
  else toast('No barcode found in that photo. Try a closer, sharper photo of the barcode.');
});

const sheet = $('#sheet');
function openSheet() {
  sheet.hidden = false;
  setTimeout(() => $('#code').focus(), 150);
}
function closeSheet() { sheet.hidden = true; $('#code').blur(); }
sheet.addEventListener('click', (e) => { if (e.target.dataset.close != null) { closeSheet(); picking = null; } });
$('#manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = norm($('#code').value);
  if (code.length < 8) return toast('Barcodes are 8 to 14 digits long.');
  $('#code').value = '';
  closeSheet();
  handleCode(code);
});

// ================= Data =================
const mem = new Map();
const PKEY = 'trubite.products.v1';
function readStore() { try { return JSON.parse(localStorage.getItem(PKEY)) || {}; } catch { return {}; } }
function storeProduct(p) {
  const all = readStore();
  all[p.code] = { p, t: Date.now() };
  const keep = Object.entries(all).sort((a, b) => b[1].t - a[1].t).slice(0, 40);
  try { localStorage.setItem(PKEY, JSON.stringify(Object.fromEntries(keep))); } catch {}
}

// Returns the product, or null if it isn't in the database. Throws on network errors.
async function fetchProduct(code) {
  if (mem.has(code)) return mem.get(code);
  try {
    const res = await fetch(`${API}${encodeURIComponent(code)}.json?fields=${FIELDS}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.status !== 1 || !data.product) return null;
    const p = data.product;
    p.code = p.code || code;
    mem.set(code, p);
    if (p.code !== code) mem.set(p.code, p);
    storeProduct(p);
    return p;
  } catch (err) {
    const saved = readStore()[code]; // offline: use the copy saved at the last scan
    if (saved) { mem.set(code, saved.p); return saved.p; }
    throw err;
  }
}

let busy = false;
async function withLoading(fn) {
  if (busy) return undefined;
  busy = true;
  $('#loading').hidden = false;
  try { return await fn(); }
  catch {
    toast(navigator.onLine === false ? 'You’re offline. Connect to the internet to look up products.' : 'Couldn’t reach the food database. Please try again.');
    return undefined;
  } finally {
    busy = false;
    $('#loading').hidden = true;
  }
}

const isUnsafe = (p) => { const r = checkProduct(p, loadProfile()); return r.contains.length > 0 || !!r.diet; };
function remember(p) {
  const s = Score.healthScore(p);
  saveHistory({ code: p.code, name: productName(p), brand: p.brands || '', score: s.score, img: p.image_front_small_url || '', alert: isUnsafe(p) });
}

function openProduct(code) {
  return withLoading(async () => {
    const p = await fetchProduct(code);
    if (!p) return go('notfound', { code });
    remember(p);
    if (isUnsafe(p)) hapticWarn();
    go('product', { code: p.code });
  });
}

// ================= Navigation =================
// Each screen on the stack keeps what it needs to redraw itself when you come back to it.
const SCREENS = { home: $('#home'), product: $('#product'), notfound: $('#product'), compare: $('#compare'), allergies: $('#allergies') };
const stack = [{ name: 'home' }];
function go(name, data = {}) {
  stack.push({ name, ...data });
  if (!NATIVE) history.pushState({ depth: stack.length }, '', '#' + name);
  render();
  window.scrollTo(0, 0);
}
function back() {
  if (stack.length <= 1) return false;
  if (!NATIVE) history.back();
  else { stack.pop(); render(); }
  return true;
}
window.addEventListener('popstate', () => {
  if (stack.length > 1) { stack.pop(); render(); }
});
function render() {
  const top = stack[stack.length - 1];
  const el = SCREENS[top.name];
  for (const s of new Set(Object.values(SCREENS))) s.hidden = s !== el;
  if (top.name === 'home') renderHome();
  if (top.name === 'product') renderProduct(mem.get(top.code));
  if (top.name === 'notfound') renderNotFound(top.code);
  if (top.name === 'compare') renderCompare(mem.get(top.a), mem.get(top.b));
  if (top.name === 'allergies') renderAllergies();
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) back(); });

// ================= Shared pieces =================
const scoreColor = (s) => s == null ? 'var(--muted)' : s >= 4.5 ? 'var(--s5)' : s >= 3.5 ? 'var(--s4)' : s >= 2.5 ? 'var(--s3)' : s >= 1.5 ? 'var(--s2)' : 'var(--s1)';
const topBar = (title) => `<div class="p-top"><button class="round" data-back type="button" aria-label="Back">${icon('arrow-left')}</button><b class="title">${esc(title)}</b></div>`;

function gauge(score, color, size = 132) {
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
  return `<div class="gauge ${size < 120 ? 'small' : ''}" style="width:${size}px;height:${size}px"><svg viewBox="0 0 132 132" fill="none" stroke-width="12" stroke-linecap="round">${out}</svg>
    <div class="num"><b>${score == null ? '?' : score}</b><span>out of 5</span></div></div>`;
}

function fmt(v, unit) {
  if (v == null) return '–';
  let n = +v;
  if (unit === 'mg') n *= 1000;
  const r = n >= 100 ? Math.round(n) : n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  return r + (unit === 'kcal' ? ' kcal' : ' ' + unit);
}
function isDrink(p) {
  const c = p.categories_tags || [];
  return c.includes('en:beverages') && !c.includes('en:dairies');
}

// Per-100 g thresholds (UK traffic-light values; drinks use their own)
const NUTRIENTS = [
  { key: 'energy-kcal', label: 'Calories', short: 'Calories', unit: 'kcal', ic: 'flame', bad: true, food: [160, 360], drink: [20, 50], words: ['Low calorie', 'Moderate calories', 'High calorie'] },
  { key: 'sugars', label: 'Sugar', short: 'Sugar', unit: 'g', ic: 'candy', bad: true, food: [5, 22.5], drink: [2.5, 11.25], words: ['Low sugar', 'Some sugar', 'Too sweet'] },
  { key: 'fat', label: 'Fat', short: 'Fat', unit: 'g', ic: 'droplet', bad: true, food: [3, 17.5], drink: [1.5, 8.75], words: ['Low fat', 'Moderate fat', 'High fat'] },
  { key: 'saturated-fat', label: 'Saturated fat', short: 'Sat. fat', unit: 'g', ic: 'droplet', bad: true, food: [1.5, 5], drink: [0.75, 2.5], words: ['Low saturated fat', 'Some saturated fat', 'High saturated fat'] },
  { key: 'salt', label: 'Salt', short: 'Salt', unit: 'g', ic: 'circle-alert', bad: true, food: [0.3, 1.5], drink: [0.3, 0.75], words: ['Low salt', 'Some salt', 'Too salty'] },
  { key: 'proteins', label: 'Protein', short: 'Protein', unit: 'g', ic: 'beef', bad: false, food: [8, 12], drink: [3, 6], words: ['Little protein', 'Some protein', 'High in protein'] },
  { key: 'fiber', label: 'Fibre', short: 'Fibre', unit: 'g', ic: 'wheat', bad: false, food: [3, 6], drink: [3, 6], words: ['Little fibre', 'Some fibre', 'High in fibre'] },
];
function nutrientValue(p, key, per = '100g') {
  const n = p.nutriments || {};
  let v = num(n[`${key}_${per}`]);
  if (key === 'energy-kcal' && v == null && num(n[`energy-kj_${per}`]) != null) v = n[`energy-kj_${per}`] / 4.184;
  return v;
}
function level(d, p, v100) {
  const [lo, hi] = isDrink(p) ? d.drink : d.food;
  const lvl = v100 <= lo ? 0 : v100 <= hi ? 1 : 2;
  return { lvl, tone: d.bad ? ['good', 'warn', 'bad'][lvl] : ['warn', 'good', 'good'][lvl], lo, hi };
}

// ================= Product screen =================
function allergyBanner(p) {
  const prof = loadProfile();
  if (!profileIsSet(prof)) {
    return `<button class="banner soft" id="setup-allergy" type="button">${icon('shield-check')}<span><b>Set up allergy alerts</b><small>Get warned when a product contains something you can’t eat.</small></span>${icon('chevron-right')}</button>`;
  }
  const r = checkProduct(p, prof);
  if (r.contains.length || r.diet) {
    const items = r.contains.map((c) => `<li><b>${esc(c.label)}</b>${c.why ? ` <small>${esc(c.why)}</small>` : ''}</li>`).join('');
    return `<section class="banner bad" role="alert">${icon('shield-alert')}<span><b>Not safe for you</b>
      ${items ? `<ul>${items}</ul>` : ''}${r.diet ? `<small class="line">${esc(r.diet)}</small>` : ''}
      ${r.traces.length ? `<small class="line">May also contain traces of ${esc(r.traces.map((t) => t.label.toLowerCase()).join(', '))}.</small>` : ''}</span></section>`;
  }
  if (r.traces.length) {
    return `<section class="banner warn">${icon('triangle-alert')}<span><b>May contain traces</b><small>${esc(r.traces.map((t) => t.label).join(', '))}. Check the pack if your allergy is severe.</small></span></section>`;
  }
  if (r.noData) {
    return `<section class="banner warn">${icon('triangle-alert')}<span><b>Allergy check not possible</b><small>There’s no ingredient list for this product yet. Read the pack.</small></span></section>`;
  }
  return `<section class="banner good">${icon('shield-check')}<span><b>Nothing from your allergy list</b><small>Based on the recorded ingredients. Always check the pack.</small></span></section>`;
}

let perView = '100g';
function keyNutrition(p) {
  const hasServ = nutrientValue(p, 'energy-kcal', 'serving') != null || nutrientValue(p, 'sugars', 'serving') != null;
  const per = perView === 'serving' && hasServ ? 'serving' : '100g';
  const tiles = NUTRIENTS.slice(0, 6).map((d) => {
    const v100 = nutrientValue(p, d.key);
    const v = nutrientValue(p, d.key, per);
    if (v == null) return `<div class="tile-n" style="--c:var(--line)"><b>–</b><span>${d.short}</span><i></i></div>`;
    const tone = v100 != null ? level(d, p, v100).tone : 'line';
    const val = d.unit === 'kcal' ? Math.round(v) : fmt(v, d.unit).replace(' g', '');
    return `<div class="tile-n" style="--c:var(--${tone})"><b>${val}<small>${d.unit === 'kcal' ? ' kcal' : ' g'}</small></b><span>${d.short}</span><i></i></div>`;
  }).join('');
  const servKcal = nutrientValue(p, 'energy-kcal', 'serving');
  const servLine = p.serving_size && servKcal != null
    ? `One serving (${esc(p.serving_size)}) has <b>${Math.round(servKcal)} kcal</b>, about ${Math.max(1, Math.round((servKcal / 2000) * 100))}% of an adult’s daily calories.`
    : '';
  return `<section class="card" id="key-nutrition">
      <div class="card-head"><h2>Nutrition</h2>
        ${hasServ ? `<div class="seg mini"><button type="button" data-per="100g" aria-pressed="${per === '100g'}">Per 100 g</button><button type="button" data-per="serving" aria-pressed="${per === 'serving'}">Per serving</button></div>` : '<span class="muted small">per 100 g</span>'}
      </div>
      <div class="ntiles">${tiles}</div>
      ${servLine ? `<p class="note">${servLine}</p>` : ''}
    </section>`;
}

function nutrientRows(p) {
  const bad = [], good = [];
  for (const d of NUTRIENTS) {
    const v = nutrientValue(p, d.key);
    if (v == null) continue;
    const { lvl, tone, lo, hi } = level(d, p, v);
    if (!d.bad && lvl === 0) continue;
    const max = hi * 1.6;
    const pos = Math.min(100, (v / max) * 100);
    const zones = d.bad ? [['m-good', lo], ['m-warn', hi - lo], ['m-bad', max - hi]] : [['m-warn', lo], ['m-good', hi - lo], ['m-good', max - hi]];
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
      val = pt.adj === 0 ? '0' : String(pt.adj).replace(/^-/, '−');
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
    const a = nutrientValue(p, k);
    const b = nutrientValue(p, k, 'serving');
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

// Healthier options are looked up once per product and kept for this session.
const altCache = new Map();
let altToken = 0;
function altCard(x, base) {
  return `<li class="alt">
      <button class="alt-open" data-open="${esc(x.p.code)}" type="button">
        <span class="alt-img">${x.p.image_front_small_url ? `<img src="${esc(x.p.image_front_small_url)}" alt="" loading="lazy">` : icon('package')}</span>
        <span class="pill" style="--c:${scoreColor(x.score)}"><i></i>${x.score}</span>
        <b>${esc(productName(x.p))}</b>
        <small>${esc(x.p.brands || '')}</small>
      </button>
      <button class="alt-cmp" data-cmp="${esc(x.p.code)}" data-base="${esc(base)}" type="button">${icon('scale')} Compare</button>
    </li>`;
}
async function loadAlternatives(p, score) {
  const token = ++altToken;
  let list = altCache.get(p.code);
  if (!list) {
    try { list = await findAlternatives(p, score, isUnsafe); altCache.set(p.code, list); } catch { list = null; }
  }
  const box = $('#alts');
  if (token !== altToken || !box) return;
  box.innerHTML = list?.length
    ? `<ul class="alts">${list.map((x) => altCard(x, p.code)).join('')}</ul>`
    : `<p class="muted small">${list ? 'No clearly healthier products found in this category yet.' : 'Couldn’t load suggestions. Check your connection.'}</p>`;
}

function renderProduct(p) {
  if (!p) return;
  const prod = SCREENS.product;
  const s = Score.healthScore(p);
  const name = productName(p);
  const meta = [p.brands, p.quantity].filter(Boolean).join(' · ');
  const color = scoreColor(s.score);
  const nr = nutrientRows(p);
  const scoreText = s.score == null
    ? 'There isn’t enough nutrition data for this product to score it.'
    : 'Based on nutrition, how processed it is and its additives.';
  const nutriColors = ['#038141', '#85bb2f', '#fecb02', '#ee8100', '#e63e11'];
  const unhealthy = s.score != null && s.score <= 3;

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
    ${topBar(name)}
    <section class="p-head">
      <div class="p-img">${p.image_front_url ? `<img src="${esc(p.image_front_url)}" alt="">` : icon('package')}</div>
      <div>
        <h1>${esc(name)}</h1>
        ${meta ? `<p class="muted">${esc(meta)}</p>` : ''}
        <div class="chips">${dietChips(p)}</div>
      </div>
    </section>
    <div class="stackx">
      ${allergyBanner(p)}
      <section class="score-card" style="--c:${color}">
        ${gauge(s.score, color)}
        <div><p class="verdict">${esc(s.verdict)}</p><p class="muted">${scoreText}</p>
          <button class="btn btn-soft btn-sm" id="cmp-this" type="button">${icon('scale')} Compare</button></div>
      </section>
      ${keyNutrition(p)}
      ${unhealthy ? `<section class="card"><div class="card-head"><h2>Healthier options</h2>${icon('sparkles', 'accent')}</div>
        <p class="muted small">Similar products with a better score${profileIsSet(loadProfile()) ? ' that fit your allergy list' : ''}.</p><div id="alts"><p class="alts-wait"><span class="spin sm"></span> Finding better choices…</p></div></section>` : ''}
    </div>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="ov">Overview</button>
      <button role="tab" aria-selected="false" data-tab="nu">Nutrition</button>
      <button role="tab" aria-selected="false" data-tab="in">Ingredients</button>
    </div>
    <div class="panel" data-panel="ov">${overview}</div>
    <div class="panel" data-panel="nu" hidden><section class="card"><h2>Nutrition facts</h2>${nutritionTable(p)}</section></div>
    <div class="panel" data-panel="in" hidden>${ingredients(p)}</div>
    <p class="source">Data from <a href="https://world.openfoodfacts.org/product/${encodeURIComponent(p.code)}" target="_blank" rel="noopener">Open Food Facts</a>, a free database built by volunteers. Always check the pack, especially for allergies. The score is a general guide, not medical advice.</p>`;

  prod.onclick = (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      prod.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === tab)));
      prod.querySelectorAll('[data-panel]').forEach((x) => (x.hidden = x.dataset.panel !== tab.dataset.tab));
      const t = prod.querySelector('.tabs');
      if (window.scrollY > t.offsetTop) window.scrollTo({ top: t.offsetTop - 80 });
      return;
    }
    const per = e.target.closest('[data-per]');
    if (per) { perView = per.dataset.per; $('#key-nutrition').outerHTML = keyNutrition(p); return; }
    const open = e.target.closest('[data-open]');
    if (open) return openProduct(open.dataset.open);
    const cmp = e.target.closest('[data-cmp]');
    if (cmp) return showCompare(cmp.dataset.base, cmp.dataset.cmp);
    if (e.target.closest('#cmp-this')) return startCompare(p.code);
    if (e.target.closest('#setup-allergy')) return go('allergies');
  };
  if (unhealthy) loadAlternatives(p, s.score);
}

function renderNotFound(code) {
  SCREENS.product.innerHTML = `
    ${topBar('')}
    <section class="nf">
      <div class="big-ic">${icon('search')}</div>
      <h1>Product not found</h1>
      <p>Barcode ${esc(code)} isn’t in Open Food Facts yet. You can add it with a few photos of the pack, and it will work for everyone after that.</p>
      <a class="btn btn-primary" href="https://world.openfoodfacts.org/cgi/product.pl?type=add&code=${encodeURIComponent(code)}" target="_blank" rel="noopener">Add this product</a>
      <button class="btn text-btn" id="again" type="button">Scan something else</button>
    </section>`;
  SCREENS.product.onclick = (e) => { if (e.target.closest('#again')) { back(); openScanner(); } };
}

window.addEventListener('scroll', () => {
  document.querySelectorAll('.p-top').forEach((t) => t.classList.toggle('scrolled', window.scrollY > 120));
}, { passive: true });

// ================= Compare =================
// picking = { first: code|null } while the user is choosing products to compare
let picking = null;
const pickSheet = $('#pick');
const pickHint = () => (picking?.first ? 'Scan the second product' : 'Scan the first product');

function startCompare(firstCode = null) {
  picking = { first: firstCode };
  openPick();
}
function openPick() {
  const first = picking.first ? mem.get(picking.first) : null;
  $('#pick-title').textContent = first ? 'Compare with…' : 'Pick the first product';
  $('#pick-sub').textContent = first ? `Choose a product to compare with ${productName(first)}.` : 'Scan it, type its number, or pick one you scanned before.';
  const h = readHistory().filter((x) => x.code !== picking.first);
  $('#pick-list').innerHTML = h.map(historyItem).join('');
  pickSheet.hidden = false;
}
function closePick(cancel = true) {
  pickSheet.hidden = true;
  if (cancel) picking = null;
}
pickSheet.addEventListener('click', (e) => {
  if (e.target.dataset.close != null) return closePick();
  const item = e.target.closest('[data-code]');
  if (item) { closePick(false); addToCompare(item.dataset.code); }
});
$('#pick-scan').onclick = () => { closePick(false); openScanner(); };
$('#pick-type').onclick = () => { closePick(false); openSheet(); };

async function addToCompare(code) {
  if (!picking) return;
  if (!picking.first) {
    const p = await withLoading(() => fetchProduct(code));
    if (p === undefined) { picking = null; return; } // network error, already reported
    if (!p) { toast('That product isn’t in the database. Try another one.'); openPick(); return; }
    picking.first = p.code;
    openPick();
    return;
  }
  if (code === picking.first) { toast('That’s the same product. Pick a different one.'); openPick(); return; }
  const a = picking.first;
  picking = null;
  showCompare(a, code);
}

function showCompare(a, b) {
  return withLoading(async () => {
    const [pa, pb] = await Promise.all([fetchProduct(a), fetchProduct(b)]);
    if (!pa || !pb) { toast('One of those products isn’t in the database.'); return; }
    remember(pa);
    remember(pb);
    go('compare', { a: pa.code, b: pb.code });
  });
}

// Values compared side by side; better is the direction that wins.
const CMP = [
  { label: 'Calories', key: 'energy-kcal', unit: 'kcal', better: 'low', noun: 'fewer calories' },
  { label: 'Sugar', key: 'sugars', unit: 'g', better: 'low', noun: 'less sugar' },
  { label: 'Fat', key: 'fat', unit: 'g', better: 'low', noun: 'less fat' },
  { label: 'Saturated fat', key: 'saturated-fat', unit: 'g', better: 'low', noun: 'less saturated fat' },
  { label: 'Salt', key: 'salt', unit: 'g', better: 'low', noun: 'less salt' },
  { label: 'Fibre', key: 'fiber', unit: 'g', better: 'high', noun: 'more fibre' },
  { label: 'Protein', key: 'proteins', unit: 'g', better: 'high', noun: 'more protein' },
];
function winnerOf(va, vb, better, minDiff) {
  if (va == null || vb == null || Math.abs(va - vb) < minDiff) return 0;
  return (better === 'low' ? va < vb : va > vb) ? 1 : 2;
}

function renderCompare(pa, pb) {
  if (!pa || !pb) return;
  const sa = Score.healthScore(pa), sb = Score.healthScore(pb);
  const win = winnerOf(sa.score, sb.score, 'high', 0.5);

  // Why the healthier one wins
  const reasons = [];
  if (win) {
    const [w, l] = win === 1 ? [pa, pb] : [pb, pa];
    for (const m of CMP) {
      const vw = nutrientValue(w, m.key), vl = nutrientValue(l, m.key);
      if (vw == null || vl == null) continue;
      const diff = m.better === 'low' ? vl - vw : vw - vl;
      const base = Math.max(vw, vl);
      if (diff > 0 && base > 0 && diff / base >= 0.2 && diff >= (m.unit === 'kcal' ? 20 : 0.3)) {
        reasons.push(m.better === 'low' ? `${Math.round((diff / vl) * 100)}% ${m.noun}` : cap(m.noun));
      }
    }
    if (num(w.nova_group) && num(w.nova_group) < 4 && +l.nova_group === 4) reasons.push('Not ultra-processed');
    const concern = (p) => (p.additives_tags || []).filter((t) => Score.additiveConcern(t).level !== 'low').length;
    if (concern(w) < concern(l)) reasons.push('Fewer worrying additives');
  }

  const col = (p, s, isWin) => `
    <button class="cmp-col ${isWin ? 'win' : ''}" data-open="${esc(p.code)}" type="button">
      <span class="badge-win">${isWin ? `${icon('trophy')} Healthier` : ''}</span>
      <span class="cmp-img">${p.image_front_small_url ? `<img src="${esc(p.image_front_small_url)}" alt="">` : icon('package')}</span>
      <b>${esc(productName(p))}</b>
      <small>${esc(p.brands || ' ')}</small>
      ${gauge(s.score, scoreColor(s.score), 96)}
      ${isUnsafe(p) ? `<span class="chip bad">${icon('shield-alert')} Not safe for you</span>` : ''}
    </button>`;

  const row = (label, va, vb, w, f = (v) => v) => `
    <div class="cmp-row"><span class="cmp-label">${label}</span>
      <span class="cmp-v ${w === 1 ? 'better' : ''}">${f(va)}</span>
      <span class="cmp-v ${w === 2 ? 'better' : ''}">${f(vb)}</span></div>`;

  const gradeRank = (g) => { const i = 'abcde'.indexOf(String(g || '').toLowerCase()); return i < 0 ? null : i; };
  const ga = gradeRank(pa.nutriscore_grade), gb = gradeRank(pb.nutriscore_grade);
  const na = num(pa.nova_group), nb = num(pb.nova_group);
  const addA = (pa.additives_tags || []).length, addB = (pb.additives_tags || []).length;

  const rows = [
    row('Health score', sa.score, sb.score, win, (v) => (v == null ? '–' : `${v} / 5`)),
    row('Nutri-Score', ga, gb, winnerOf(ga, gb, 'low', 1), (v) => (v == null ? '–' : 'ABCDE'[v])),
    row('Processing (NOVA)', na, nb, winnerOf(na, nb, 'low', 1), (v) => (v == null ? '–' : String(v))),
    ...CMP.map((m) => {
      const va = nutrientValue(pa, m.key), vb = nutrientValue(pb, m.key);
      return row(m.label, va, vb, winnerOf(va, vb, m.better, m.unit === 'kcal' ? 5 : 0.1), (v) => fmt(v, m.unit));
    }),
    row('Additives', addA, addB, winnerOf(addA, addB, 'low', 1)),
  ].join('');

  const verdict = win
    ? `<b>${esc(productName(win === 1 ? pa : pb))}</b> is the healthier choice.`
    : sa.score == null || sb.score == null ? 'One of these products doesn’t have enough data to compare scores.' : 'These two are about the same for your health.';

  SCREENS.compare.innerHTML = `
    ${topBar('Comparison')}
    <div class="panel">
      <div class="cmp-head">${col(pa, sa, win === 1)}${col(pb, sb, win === 2)}<span class="vs">vs</span></div>
      <section class="card verdict-card">
        <p>${verdict}</p>
        ${reasons.length ? `<ul class="reasons">${reasons.slice(0, 5).map((r) => `<li>${icon('check')}${esc(r)}</li>`).join('')}</ul>` : ''}
      </section>
      <section class="card"><div class="card-head"><h2>Side by side</h2><span class="muted small">per 100 g</span></div>
        <div class="cmp-table">${rows}</div>
        <p class="note">The better value in each row is highlighted.</p>
      </section>
      <button class="btn btn-soft" id="cmp-again" type="button">${icon('arrow-left-right')} Compare something else</button>
    </div>`;
  SCREENS.compare.onclick = (e) => {
    const open = e.target.closest('[data-open]');
    if (open) return openProduct(open.dataset.open);
    if (e.target.closest('#cmp-again')) startCompare(pa.code);
  };
}

// ================= Allergy profile =================
function renderAllergies() {
  const prof = loadProfile();
  $('#allergy-list').innerHTML = ALLERGENS.map((a) => `
    <li><label class="toggle">
      <span><b>${a.label}</b><small>${a.hint}</small></span>
      <input type="checkbox" data-allergen="${a.id}" ${prof.ids.includes(a.id) ? 'checked' : ''}>
      <i aria-hidden="true"></i>
    </label></li>`).join('');
  $('#custom-list').innerHTML = prof.custom.map((w, i) =>
    `<span class="chip removable">${esc(w)}<button type="button" data-remove="${i}" aria-label="Remove ${esc(w)}">${icon('x')}</button></span>`).join('');
  document.querySelectorAll('#diet [data-diet]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.diet === prof.diet)));
}
$('#allergy-list').addEventListener('change', (e) => {
  const id = e.target.dataset.allergen;
  if (!id) return;
  const prof = loadProfile();
  prof.ids = e.target.checked ? [...new Set([...prof.ids, id])] : prof.ids.filter((x) => x !== id);
  saveProfile(prof);
});
$('#custom-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const w = $('#custom-input').value.trim().toLowerCase();
  if (!w) return;
  const prof = loadProfile();
  if (!prof.custom.includes(w)) prof.custom.push(w);
  saveProfile(prof);
  $('#custom-input').value = '';
  renderAllergies();
});
$('#custom-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-remove]');
  if (!b) return;
  const prof = loadProfile();
  prof.custom.splice(+b.dataset.remove, 1);
  saveProfile(prof);
  renderAllergies();
});
$('#diet').addEventListener('click', (e) => {
  const b = e.target.closest('[data-diet]');
  if (!b) return;
  const prof = loadProfile();
  prof.diet = b.dataset.diet;
  saveProfile(prof);
  renderAllergies();
});

// ================= Home & history =================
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
function historyItem(x) {
  return `
    <li><button class="item" data-code="${esc(x.code)}" type="button">
      ${x.img ? `<img class="thumb" src="${esc(x.img)}" alt="">` : `<span class="thumb">${icon('package')}</span>`}
      <span><b>${esc(x.name)}</b><small>${x.alert ? `<em class="warn-txt">${icon('shield-alert')} Not safe for you</em>` : esc(x.brand || 'Barcode ' + x.code)}</small></span>
      <span class="pill" style="--c:${scoreColor(x.score)}"><i></i>${x.score == null ? '?' : x.score}</span>
    </button></li>`;
}

function renderHome() {
  const h = readHistory();
  $('#history-empty').hidden = h.length > 0;
  $('#clear').hidden = !h.length;
  $('#history').innerHTML = h.map(historyItem).join('');
  const prof = loadProfile();
  const names = [...ALLERGENS.filter((a) => prof.ids.includes(a.id)).map((a) => a.label), ...prof.custom.map(cap)];
  if (prof.diet) names.push(cap(prof.diet));
  $('#allergy-sum').textContent = names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '') : 'Not set up';
}
$('#history').addEventListener('click', (e) => {
  const b = e.target.closest('[data-code]');
  if (b) openProduct(b.dataset.code);
});
$('#clear').addEventListener('click', () => { try { localStorage.removeItem(HKEY); } catch {} renderHome(); });

// ================= Misc =================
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
$('#compare-btn').addEventListener('click', () => startCompare());
$('#allergy-btn').addEventListener('click', () => go('allergies'));
$('#scan-close').addEventListener('click', () => { closeScanner(); picking = null; });
$('#scan-type').addEventListener('click', async () => { await closeScanner(); openSheet(); });
$('#scan-close').innerHTML = icon('x');
$('#ic-type').innerHTML = icon('keyboard');
$('#ic-photo').innerHTML = icon('image');
$('#ic-compare').innerHTML = icon('scale');
$('#ic-allergy').innerHTML = icon('shield-alert');
document.querySelector('#allergies [data-back]').innerHTML = icon('arrow-left');
document.addEventListener('visibilitychange', () => { if (document.hidden && scanning && !NATIVE) closeScanner(); });

if (NATIVE) {
  SystemBars.setStyle({ style: SystemBarsStyle.Default }).catch(() => {});
  // Android back button: close whatever is on top, otherwise leave the app.
  App.addListener('backButton', () => {
    if (!sheet.hidden) { closeSheet(); picking = null; }
    else if (!pickSheet.hidden) closePick();
    else if (scanning) { closeScanner(); picking = null; }
    else if (!back()) App.exitApp();
  });
} else {
  if (location.hash) history.replaceState(null, '', location.pathname);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
render();
