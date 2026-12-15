{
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

  const video = $('#video');
  let stream = null;
  let scanning = false;
  let detector = null;
  let busy = false;

  // ---------- Barcode helpers ----------
  function validEAN(code) {
    if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
    const d = code.split('').map(Number);
    const check = d.pop();
    const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
    return (10 - (sum % 10)) % 10 === check;
  }

  async function getDetector() {
    if (!('BarcodeDetector' in window)) return null;
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter((f) => supported.includes(f));
      return want.length ? new BarcodeDetector({ formats: want }) : null;
    } catch { return null; }
  }

  // ZXing fallback (iPhone, Firefox, desktop): decode frames we draw onto our own canvas.
  let zxCore = null;
  const grab = document.createElement('canvas');
  const gctx = grab.getContext('2d', { willReadFrequently: true });
  function zxDecode(source, w, h) {
    if (!window.ZXing) return null;
    if (!zxCore) {
      const F = ZXing.BarcodeFormat;
      const hints = new Map();
      hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E]);
      hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      zxCore = new ZXing.MultiFormatReader();
      zxCore.setHints(hints);
    }
    const k = Math.min(1, 1280 / Math.max(w, h));
    grab.width = Math.round(w * k);
    grab.height = Math.round(h * k);
    gctx.drawImage(source, 0, 0, grab.width, grab.height);
    try {
      const lum = new ZXing.HTMLCanvasElementLuminanceSource(grab);
      return zxCore.decodeWithState(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(lum))).getText();
    } catch { return null; }
  }

  // ---------- Camera ----------
  async function startCamera() {
    const msg = $('#cam-msg');
    if (!navigator.mediaDevices?.getUserMedia) {
      msg.textContent = 'This browser cannot open the camera here. The page must be opened over https. Use "Scan from a photo" or type the number.';
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (e) {
      msg.textContent = e.name === 'NotAllowedError'
        ? 'Camera permission was refused. Allow it in your browser settings, or scan from a photo.'
        : 'Could not open the camera (' + e.name + '). Try scanning from a photo.';
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    $('#cam').classList.add('live');
    $('#cam-idle').hidden = true;
    $('#cam-tools').hidden = false;
    setupTorch();
    scanning = true;
    detector = detector || (await getDetector());
    if (!detector && !window.ZXing) { toast('Scanner failed to load. Type the number instead.'); return; }
    scanLoop();
  }

  async function scanLoop() {
    if (!scanning) return;
    if (video.readyState >= 2 && video.videoWidth) {
      let code = null;
      if (detector) {
        try {
          const found = await detector.detect(video);
          code = found.map((b) => norm(b.rawValue)).find(validEAN) || null;
        } catch {}
      } else {
        code = zxDecode(video, video.videoWidth, video.videoHeight);
      }
      if (code && scanning) { onCode(code); return; }
    }
    setTimeout(scanLoop, detector ? 120 : 180);
  }

  function stopCamera() {
    scanning = false;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    $('#cam').classList.remove('live');
    $('#cam-idle').hidden = false;
    $('#cam-tools').hidden = true;
    $('#torch').hidden = true;
  }

  function setupTorch() {
    const track = stream?.getVideoTracks()[0];
    const caps = track?.getCapabilities?.() || {};
    if (!caps.torch) return;
    let on = false;
    const b = $('#torch');
    b.hidden = false;
    b.onclick = async () => {
      on = !on;
      try { await track.applyConstraints({ advanced: [{ torch: on }] }); b.classList.toggle('on', on); } catch {}
    };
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

  function onCode(raw) {
    const code = norm(raw);
    if (!validEAN(code) || busy) return;
    navigator.vibrate?.(60);
    stopCamera();
    lookup(code);
  }

  // ---------- Photo fallback ----------
  $('#photo').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let code = null;
    try {
      const img = await createImageBitmap(file);
      detector = detector || (await getDetector());
      if (detector) {
        const found = await detector.detect(img).catch(() => []);
        code = found.map((b) => norm(b.rawValue)).find(validEAN) || null;
      }
      if (!code) {
        const raw = zxDecode(img, img.width, img.height);
        if (raw && validEAN(norm(raw))) code = norm(raw);
      }
    } catch {}
    if (code) lookup(code);
    else toast('No barcode found in that photo. Fill the frame with the barcode and try again.');
  });

  // ---------- Manual entry ----------
  $('#manual').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = norm($('#code').value);
    if (code.length < 8) return toast('Barcodes are 8 to 14 digits long.');
    if (!validEAN(code)) toast('That number does not pass the barcode check digit, looking it up anyway.');
    lookup(code);
  });

  // ---------- Lookup ----------
  const cache = new Map();
  async function lookup(code, fromHistory) {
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
      if (data.status !== 1 || !data.product) { showNotFound(code); return; }
      const p = data.product;
      p.code = p.code || code;
      const s = Score.healthScore(p);
      saveHistory({ code, name: p.product_name || p.product_name_en || 'Unnamed product', brand: p.brands || '', score: s.score, img: p.image_front_small_url || '' });
      showProduct(p, s, fromHistory);
    } catch (err) {
      toast(navigator.onLine === false ? 'You are offline. Connect to the internet to look up products.' : 'Could not reach the food database. Try again in a moment.');
    } finally {
      busy = false;
      $('#loading').hidden = true;
    }
  }

  // ---------- Views ----------
  function openProductView() {
    $('#scan-view').hidden = true;
    $('#product-view').hidden = false;
    window.scrollTo(0, 0);
    if (location.hash !== '#product') history.pushState({ v: 'product' }, '', '#product');
  }
  function openScanView() {
    $('#product-view').hidden = true;
    $('#scan-view').hidden = false;
    renderHistory();
  }
  $('#back').addEventListener('click', () => { if (location.hash === '#product') history.back(); else openScanView(); });
  window.addEventListener('popstate', () => { if (location.hash !== '#product') openScanView(); });

  function showNotFound(code) {
    $('#product').innerHTML = `
      <section class="nf">
        <h2>Not in the database yet</h2>
        <p>Barcode <b>${esc(code)}</b> isn't in Open Food Facts, the free product database this app uses.</p>
        <p>You can add it in a couple of minutes with photos of the pack, and it will work for everyone after that.</p>
        <a class="btn primary" href="https://world.openfoodfacts.org/cgi/product.pl?type=add&code=${encodeURIComponent(code)}" target="_blank" rel="noopener">Add this product</a>
      </section>`;
    openProductView();
  }

  const scoreColor = (s) => s == null ? 'var(--muted)' : s >= 4.5 ? 'var(--s5)' : s >= 3.5 ? 'var(--s4)' : s >= 2.5 ? 'var(--s3)' : s >= 1.5 ? 'var(--s2)' : 'var(--s1)';

  function stars(s) {
    let out = '';
    for (let i = 1; i <= 5; i++) {
      const fill = s >= i ? 100 : s >= i - 0.5 ? 50 : 0;
      out += `<span class="star" style="--f:${fill}%"></span>`;
    }
    return `<span class="stars" aria-hidden="true">${out}</span>`;
  }

  // Nutrition rows: [label, key, unit, indent, dailyValue]
  const NUTRI = [
    ['Energy', 'energy-kcal', 'kcal', 0, 2000],
    ['Fat', 'fat', 'g', 0, 70],
    ['Saturated fat', 'saturated-fat', 'g', 1, 20],
    ['Trans fat', 'trans-fat', 'g', 1],
    ['Cholesterol', 'cholesterol', 'mg', 0, 300],
    ['Carbohydrate', 'carbohydrates', 'g', 0, 260],
    ['Sugars', 'sugars', 'g', 1, 90],
    ['Added sugars', 'added-sugars', 'g', 1, 50],
    ['Fibre', 'fiber', 'g', 0, 30],
    ['Protein', 'proteins', 'g', 0, 50],
    ['Salt', 'salt', 'g', 0, 6],
    ['Sodium', 'sodium', 'mg', 1, 2400],
    ['Potassium', 'potassium', 'mg', 0],
    ['Calcium', 'calcium', 'mg', 0],
    ['Iron', 'iron', 'mg', 0],
    ['Vitamin C', 'vitamin-c', 'mg', 0],
    ['Caffeine', 'caffeine', 'mg', 0],
  ];
  function fmt(v, unit) {
    if (v == null || v === '' || isNaN(+v)) return '';
    let n = +v;
    if (unit === 'mg') n = n * 1000; // OFF stores these in grams
    const r = n >= 100 ? Math.round(n) : n >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
    return r + ' ' + unit;
  }

  function nutritionTable(p) {
    const n = p.nutriments || {};
    const hasServing = NUTRI.some(([, k]) => n[k + '_serving'] != null);
    const rows = NUTRI.map(([label, k, unit, ind, dv]) => {
      let per100 = n[k + '_100g'];
      let perServ = n[k + '_serving'];
      if (k === 'energy-kcal' && per100 == null && n['energy-kj_100g'] != null) per100 = n['energy-kj_100g'] / 4.184;
      if (per100 == null && perServ == null) return '';
      const dvPct = dv && perServ != null ? Math.round(((unit === 'mg' ? perServ * 1000 : perServ) / dv) * 100) + '%' : '';
      return `<tr class="${ind ? 'ind' : ''}${k === 'energy-kcal' ? ' big' : ''}">
        <th scope="row">${label}</th><td>${fmt(per100, unit)}</td>${hasServing ? `<td>${fmt(perServ, unit)}</td><td>${dvPct}</td>` : ''}</tr>`;
    }).join('');
    if (!rows.trim()) return '<p class="muted">No nutrition information on file for this product.</p>';
    return `<div class="label">
      <h3>Nutrition facts</h3>
      ${p.serving_size ? `<p class="serv">Serving size <b>${esc(p.serving_size)}</b></p>` : ''}
      <div class="scroll"><table>
        <thead><tr><th></th><th>Per 100 g</th>${hasServing ? '<th>Per serving</th><th>% DV*</th>' : ''}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      ${hasServing ? '<p class="fine">*Percent of daily value per serving, based on a 2,000 kcal adult diet.</p>' : ''}
    </div>`;
  }

  const LEVEL_TEXT = { fat: 'fat', 'saturated-fat': 'saturated fat', sugars: 'sugar', salt: 'salt' };
  function highlights(p) {
    const n = p.nutriments || {};
    const good = [], bad = [];
    for (const [k, lvl] of Object.entries(p.nutrient_levels || {})) {
      const name = LEVEL_TEXT[k];
      if (!name) continue;
      const v = n[k + '_100g'];
      const amt = v != null ? ` (${fmt(v, 'g')} per 100 g)` : '';
      if (lvl === 'high') bad.push(`High in ${name}${amt}`);
      if (lvl === 'low') good.push(`Low in ${name}${amt}`);
    }
    if (+n.fiber_100g >= 6) good.push(`High in fibre (${fmt(n.fiber_100g, 'g')} per 100 g)`);
    else if (+n.fiber_100g >= 3) good.push(`Source of fibre (${fmt(n.fiber_100g, 'g')} per 100 g)`);
    if (+n.proteins_100g >= 12) good.push(`High in protein (${fmt(n.proteins_100g, 'g')} per 100 g)`);
    const kcal = +n['energy-kcal_100g'];
    if (kcal >= 450) bad.push(`Very energy dense (${Math.round(kcal)} kcal per 100 g)`);
    if (+p.nova_group === 4) bad.push('Ultra-processed');
    const ia = p.ingredients_analysis_tags || [];
    if (ia.includes('en:palm-oil')) bad.push('Contains palm oil');
    if (!good.length && !bad.length) return '';
    const li = (arr, cls) => arr.map((t) => `<li class="${cls}">${esc(t)}</li>`).join('');
    return `<section class="sec"><h2>At a glance</h2><ul class="hl">${li(bad, 'bad')}${li(good, 'good')}</ul></section>`;
  }

  function dietBadges(p) {
    const ia = p.ingredients_analysis_tags || [];
    const out = [];
    const pick = (yes, no, maybe, label) => {
      if (ia.includes(yes)) out.push(['yes', label]);
      else if (ia.includes(no)) out.push(['no', 'Not ' + label.toLowerCase()]);
      else if (ia.includes(maybe)) out.push(['maybe', label + '?']);
    };
    pick('en:vegan', 'en:non-vegan', 'en:maybe-vegan', 'Vegan');
    pick('en:vegetarian', 'en:non-vegetarian', 'en:maybe-vegetarian', 'Vegetarian');
    if (ia.includes('en:palm-oil-free')) out.push(['yes', 'Palm oil free']);
    else if (ia.includes('en:palm-oil')) out.push(['no', 'Contains palm oil']);
    else if (ia.includes('en:may-contain-palm-oil')) out.push(['maybe', 'May contain palm oil']);
    return out.map(([c, t]) => `<span class="badge ${c}">${esc(t)}</span>`).join('');
  }

  function ingredientsBlock(p) {
    let txt = p.ingredients_text_en || p.ingredients_text || '';
    if (!txt) return '<p class="muted">No ingredient list on file for this product.</p>';
    // OFF marks allergens with _underscores_; show them in bold.
    let html = esc(txt).replace(/_([^_]+)_/g, '<b class="alg">$1</b>');
    const allergens = (p.allergens_tags || []).map(tagName);
    const traces = (p.traces_tags || []).map(tagName);
    return `<p class="ing">${html}</p>
      <div class="alg-box">
        <p><b>Allergens:</b> ${allergens.length ? allergens.map((a) => `<span class="badge no">${esc(cap(a))}</span>`).join(' ') : 'None declared'}</p>
        ${traces.length ? `<p><b>May contain:</b> ${traces.map((a) => `<span class="badge maybe">${esc(cap(a))}</span>`).join(' ')}</p>` : ''}
      </div>`;
  }

  function additivesBlock(p) {
    const tags = p.additives_tags || [];
    if (!tags.length) return '<p class="muted">No additives listed.</p>';
    return `<ul class="adds">${tags.map((t) => {
      const code = Score.additiveCode(t);
      const c = Score.additiveConcern(t);
      const name = ADDITIVE_NAMES[code.replace(/[^a-z0-9]/g, '')] || '';
      return `<li class="${c.level}">
        <span class="code">${esc(code.replace(/^e/, 'E'))}</span>
        <span class="nm">${esc(name || 'Food additive')}${c.why ? `<small>${esc(c.why)}</small>` : ''}</span>
        <span class="lvl">${c.level === 'low' ? 'Low risk' : c.level === 'moderate' ? 'Moderate' : 'High concern'}</span>
      </li>`;
    }).join('')}</ul>`;
  }

  function gradeChip(kind, g) {
    g = String(g || '').toLowerCase();
    if (!/^[a-e1-4]$/.test(g)) return `<div class="grade"><span class="g none">?</span><span>${kind}</span></div>`;
    return `<div class="grade"><span class="g g-${g}">${g.toUpperCase()}</span><span>${kind}</span></div>`;
  }

  function showProduct(p, s) {
    const name = p.product_name || p.product_name_en || p.generic_name || 'Unnamed product';
    const meta = [p.brands, p.quantity].filter(Boolean).join(' · ');
    const color = scoreColor(s.score);
    const parts = s.parts.map((pt) => {
      let val, pct, cls;
      if (pt.key === 'nutrition') {
        val = pt.value == null ? '–' : pt.value + ' / 5';
        pct = pt.value == null ? 0 : (pt.value / 5) * 100;
        cls = pt.value >= 4 ? 'ok' : pt.value >= 3 ? 'mid' : 'bad';
      } else {
        val = pt.adj === 0 ? '0' : pt.adj.toFixed(2).replace(/0$/, '');
        pct = Math.min(100, (Math.abs(pt.adj) / (pt.key === 'additives' ? 1.5 : 0.75)) * 100);
        cls = pt.adj === 0 ? 'ok' : pt.adj > -0.5 ? 'mid' : 'bad';
      }
      return `<li><div class="pl"><b>${pt.label}</b><span>${esc(pt.text)}</span></div>
        <div class="pv ${cls}">${val}</div>
        <div class="meter ${pt.key === 'nutrition' ? '' : 'neg'}"><i class="${cls}" style="width:${pct}%"></i></div></li>`;
    }).join('');

    const categories = (p.categories || '').split(',').map((c) => c.trim()).filter(Boolean).slice(-3);
    const more = [
      ['Categories', categories.join(', ')],
      ['Labels', p.labels],
      ['Origin of ingredients', p.origins],
      ['Sold in', p.countries],
      ['Stores', p.stores],
      ['Barcode', p.code],
    ].filter(([, v]) => v);

    $('#product').innerHTML = `
      <section class="hero">
        <div class="pic">${p.image_front_url ? `<img src="${esc(p.image_front_url)}" alt="Front of ${esc(name)}">` : '<div class="noimg">No photo</div>'}</div>
        <div class="who">
          <h2>${esc(name)}</h2>
          ${meta ? `<p class="meta">${esc(meta)}</p>` : ''}
          <div class="diet">${dietBadges(p)}</div>
        </div>
      </section>

      <section class="score" style="--c:${color}">
        <div class="ring"><b>${s.score == null ? '?' : s.score}</b><span>/ 5</span></div>
        <div class="sv">
          ${s.score != null ? stars(s.score) : ''}
          <p class="verdict">${esc(s.verdict)}</p>
          <p class="muted small">Health score</p>
        </div>
      </section>

      <section class="sec">
        <h2>How the score is worked out</h2>
        <ul class="parts">${parts}</ul>
        <p class="fine">Starts from the Nutri-Score grade (A = 5 … E = 1), then takes off up to 0.75 for ultra-processing and up to 1.5 for additives of concern. Rounded to the nearest half point.</p>
      </section>

      ${highlights(p)}

      <section class="sec grades">
        ${gradeChip('Nutri-Score', p.nutriscore_grade)}
        ${gradeChip('NOVA processing', p.nova_group)}
        ${gradeChip('Eco-Score', p.ecoscore_grade)}
      </section>

      <section class="sec">${nutritionTable(p)}</section>

      <section class="sec"><h2>What's in it</h2>${ingredientsBlock(p)}</section>

      <section class="sec"><h2>Additives</h2>${additivesBlock(p)}</section>

      ${more.length ? `<section class="sec"><h2>More details</h2><dl class="more">${more.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>` : ''}

      <section class="sec foot">
        <p>Data from <a href="https://world.openfoodfacts.org/product/${encodeURIComponent(p.code)}" target="_blank" rel="noopener">Open Food Facts</a>, a free database filled in by volunteers. Always check the pack, especially for allergies. The health score is a general guide, not medical advice.</p>
      </section>`;
    openProductView();
  }

  // ---------- History ----------
  const HKEY = 'labelscan.history.v1';
  function readHistory() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } }
  function saveHistory(item) {
    const h = readHistory().filter((x) => x.code !== item.code);
    h.unshift({ ...item, at: Date.now() });
    try { localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 30))); } catch {}
  }
  function renderHistory() {
    const h = readHistory();
    $('#history-wrap').hidden = !h.length;
    $('#history').innerHTML = h.map((x) => `
      <li><button data-code="${esc(x.code)}">
        ${x.img ? `<img src="${esc(x.img)}" alt="">` : '<span class="ph"></span>'}
        <span class="ht"><b>${esc(x.name)}</b><small>${esc(x.brand)}</small></span>
        <span class="hs" style="--c:${scoreColor(x.score)}">${x.score == null ? '?' : x.score}</span>
      </button></li>`).join('');
  }
  $('#history').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-code]');
    if (b) lookup(b.dataset.code, true);
  });
  $('#clear').addEventListener('click', () => { try { localStorage.removeItem(HKEY); } catch {} renderHistory(); });

  // ---------- Misc ----------
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 4000);
  }

  $('#start').addEventListener('click', startCamera);
  $('#stop').addEventListener('click', stopCamera);
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) stopCamera(); });

  if (location.hash === '#product') history.replaceState(null, '', location.pathname);
  renderHistory();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  const ADDITIVE_NAMES = {
    e100: 'Curcumin (colour)', e101: 'Riboflavin (colour)', e102: 'Tartrazine (colour)', e104: 'Quinoline yellow (colour)',
    e110: 'Sunset yellow (colour)', e120: 'Carmine (colour)', e122: 'Azorubine (colour)', e124: 'Ponceau 4R (colour)',
    e129: 'Allura red (colour)', e133: 'Brilliant blue (colour)', e140: 'Chlorophyll (colour)', e141: 'Copper chlorophyll (colour)',
    e150a: 'Plain caramel (colour)', e150b: 'Caustic sulphite caramel', e150c: 'Ammonia caramel', e150d: 'Sulphite ammonia caramel',
    e160a: 'Carotenes (colour)', e160b: 'Annatto (colour)', e160c: 'Paprika extract (colour)', e162: 'Beetroot red (colour)',
    e163: 'Anthocyanins (colour)', e170: 'Calcium carbonate', e171: 'Titanium dioxide (colour)',
    e200: 'Sorbic acid (preservative)', e202: 'Potassium sorbate (preservative)', e210: 'Benzoic acid (preservative)',
    e211: 'Sodium benzoate (preservative)', e220: 'Sulphur dioxide (preservative)', e223: 'Sodium metabisulphite',
    e224: 'Potassium metabisulphite', e250: 'Sodium nitrite (preservative)', e252: 'Potassium nitrate (preservative)',
    e260: 'Acetic acid', e262: 'Sodium acetates', e270: 'Lactic acid', e281: 'Sodium propionate', e282: 'Calcium propionate',
    e290: 'Carbon dioxide', e296: 'Malic acid', e300: 'Ascorbic acid (vitamin C)', e301: 'Sodium ascorbate',
    e306: 'Tocopherols (vitamin E)', e307: 'Alpha-tocopherol', e310: 'Propyl gallate', e316: 'Sodium erythorbate',
    e319: 'TBHQ (antioxidant)', e320: 'BHA (antioxidant)', e321: 'BHT (antioxidant)', e322: 'Lecithins (emulsifier)',
    e322i: 'Lecithin (emulsifier)', e325: 'Sodium lactate', e330: 'Citric acid', e331: 'Sodium citrates', e332: 'Potassium citrates',
    e333: 'Calcium citrates', e334: 'Tartaric acid', e338: 'Phosphoric acid', e339: 'Sodium phosphates', e340: 'Potassium phosphates',
    e341: 'Calcium phosphates', e350: 'Sodium malates', e392: 'Rosemary extract', e400: 'Alginic acid', e401: 'Sodium alginate',
    e406: 'Agar', e407: 'Carrageenan', e410: 'Locust bean gum', e412: 'Guar gum', e414: 'Gum arabic', e415: 'Xanthan gum',
    e420: 'Sorbitol (sweetener)', e421: 'Mannitol', e422: 'Glycerol', e433: 'Polysorbate 80', e440: 'Pectins',
    e440a: 'Pectin', e450: 'Diphosphates', e451: 'Triphosphates', e452: 'Polyphosphates', e460: 'Cellulose',
    e461: 'Methyl cellulose', e464: 'Hydroxypropyl methyl cellulose', e466: 'Carboxymethyl cellulose', e471: 'Mono- and diglycerides of fatty acids',
    e472e: 'DATEM (emulsifier)', e475: 'Polyglycerol esters', e476: 'PGPR (emulsifier)', e481: 'Sodium stearoyl lactylate',
    e491: 'Sorbitan monostearate', e500: 'Sodium carbonates', e500ii: 'Sodium bicarbonate', e501: 'Potassium carbonates',
    e503: 'Ammonium carbonates', e504: 'Magnesium carbonates', e508: 'Potassium chloride', e509: 'Calcium chloride',
    e516: 'Calcium sulphate', e524: 'Sodium hydroxide', e551: 'Silicon dioxide (anti-caking)', e553b: 'Talc',
    e570: 'Fatty acids', e575: 'Glucono-delta-lactone', e621: 'Monosodium glutamate (MSG)', e627: 'Disodium guanylate',
    e631: 'Disodium inosinate', e635: 'Disodium ribonucleotides', e901: 'Beeswax', e903: 'Carnauba wax', e904: 'Shellac',
    e920: 'L-cysteine', e941: 'Nitrogen', e950: 'Acesulfame K (sweetener)', e951: 'Aspartame (sweetener)',
    e952: 'Cyclamate (sweetener)', e954: 'Saccharin (sweetener)', e955: 'Sucralose (sweetener)', e960: 'Steviol glycosides (sweetener)',
    e965: 'Maltitol (sweetener)', e967: 'Xylitol (sweetener)', e968: 'Erythritol (sweetener)', e1400: 'Dextrin',
    e1404: 'Oxidised starch', e1412: 'Distarch phosphate', e1414: 'Acetylated distarch phosphate', e1420: 'Acetylated starch',
    e1422: 'Acetylated distarch adipate', e1442: 'Hydroxypropyl distarch phosphate', e1450: 'Starch sodium octenyl succinate',
    e1520: 'Propylene glycol',
  };
}
