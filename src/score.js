// Health score out of 5, built from three parts:
//   1. Nutrition  - Nutri-Score grade (official from Open Food Facts, or estimated from the nutrition table)
//   2. Processing - NOVA group (ultra-processed foods lose points)
//   3. Additives  - additives that health agencies or studies have flagged
// Every rule lives here so it can be tuned in one place.

(function (root) {
  const GRADE_BASE = { a: 5, b: 4, c: 3, d: 2, e: 1 };
  const NOVA_ADJ = { 1: 0, 2: 0, 3: -0.25, 4: -0.75 };

  // Additives flagged by regulators or a body of research. Kept short and conservative.
  const HIGH = {
    e102: 'Linked to hyperactivity in children (EU warning label)',
    e104: 'Linked to hyperactivity in children (EU warning label)',
    e110: 'Linked to hyperactivity in children (EU warning label)',
    e122: 'Linked to hyperactivity in children (EU warning label)',
    e124: 'Linked to hyperactivity in children (EU warning label)',
    e129: 'Linked to hyperactivity in children (EU warning label)',
    e171: 'Banned as a food additive in the EU since 2022',
    e249: 'Nitrite: forms nitrosamines; linked to colorectal cancer in processed meat',
    e250: 'Nitrite: forms nitrosamines; linked to colorectal cancer in processed meat',
    e251: 'Nitrate: can convert to nitrites',
    e252: 'Nitrate: can convert to nitrites',
    e320: 'BHA: classed as possibly carcinogenic (IARC 2B)',
    e321: 'BHT: possible endocrine disruptor',
    e951: 'Aspartame: classed as possibly carcinogenic (IARC 2B, 2023)',
  };
  const MODERATE = {
    e150c: 'Ammonia caramel: may contain 4-MEI',
    e150d: 'Sulphite ammonia caramel: may contain 4-MEI',
    e211: 'Sodium benzoate: can form benzene with vitamin C',
    e220: 'Sulphites: can trigger asthma and sensitivity',
    e221: 'Sulphites: can trigger asthma and sensitivity',
    e223: 'Sulphites: can trigger asthma and sensitivity',
    e224: 'Sulphites: can trigger asthma and sensitivity',
    e228: 'Sulphites: can trigger asthma and sensitivity',
    e338: 'Phosphates: high intake linked to heart and kidney strain',
    e339: 'Phosphates: high intake linked to heart and kidney strain',
    e340: 'Phosphates: high intake linked to heart and kidney strain',
    e341: 'Phosphates: high intake linked to heart and kidney strain',
    e450: 'Phosphates: high intake linked to heart and kidney strain',
    e451: 'Phosphates: high intake linked to heart and kidney strain',
    e452: 'Phosphates: high intake linked to heart and kidney strain',
    e407: 'Carrageenan: may irritate the gut',
    e433: 'Polysorbate 80 emulsifier: may disturb gut bacteria',
    e466: 'Carboxymethylcellulose emulsifier: may disturb gut bacteria',
    e471: 'Mono- and diglycerides: emulsifier under study for heart risk',
    e950: 'Acesulfame K: artificial sweetener under review',
    e955: 'Sucralose: artificial sweetener under review',
    e952: 'Cyclamate: artificial sweetener, banned in the US',
    e954: 'Saccharin: artificial sweetener',
  };

  const steps = (v, t) => (v == null ? 0 : t.filter((x) => v > x).length);
  const num = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);

  function isBeverage(p) {
    const c = p.categories_tags || [];
    return c.includes('en:beverages') && !c.includes('en:dairies') && !c.includes('en:plant-based-milks');
  }

  // Nutri-Score estimate (2017 algorithm) for products without an official grade.
  function estimateNutriScore(p) {
    const n = p.nutriments || {};
    let kj = num(n['energy-kj_100g']) ?? num(n.energy_100g);
    const kcal = num(n['energy-kcal_100g']);
    if (kj == null && kcal != null) kj = kcal * 4.184;
    const sugar = num(n.sugars_100g);
    const sat = num(n['saturated-fat_100g']);
    let sodium = num(n.sodium_100g);
    const salt = num(n.salt_100g);
    if (sodium == null && salt != null) sodium = salt / 2.5;
    if (kj == null || sugar == null || sat == null || sodium == null) return null;

    const fiber = num(n.fiber_100g);
    const protein = num(n.proteins_100g);
    const fv = num(n['fruits-vegetables-nuts-estimate-from-ingredients_100g']) ??
      num(n['fruits-vegetables-nuts_100g']) ?? 0;
    const bev = isBeverage(p);
    const mg = sodium * 1000;

    const neg = bev
      ? steps(kj, [0, 30, 60, 90, 120, 150, 180, 210, 240, 270]) +
        steps(sugar, [0, 1.5, 3, 4.5, 6, 7.5, 9, 10.5, 12, 13.5]) +
        steps(sat, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) +
        steps(mg, [90, 180, 270, 360, 450, 540, 630, 720, 810, 900])
      : steps(kj, [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350]) +
        steps(sugar, [4.5, 9, 13.5, 18, 22.5, 27, 31, 36, 40, 45]) +
        steps(sat, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) +
        steps(mg, [90, 180, 270, 360, 450, 540, 630, 720, 810, 900]);
    const fvp = bev ? (fv > 80 ? 10 : fv > 60 ? 4 : fv > 40 ? 2 : 0) : (fv > 80 ? 5 : fv > 60 ? 2 : fv > 40 ? 1 : 0);
    const fib = steps(fiber, [0.9, 1.9, 2.8, 3.7, 4.7]);
    const pro = steps(protein, [1.6, 3.2, 4.8, 6.4, 8.0]);
    const score = neg >= 11 && fvp < 5 ? neg - fvp - fib : neg - fvp - fib - pro;

    let grade;
    if (bev) {
      const water = (p.categories_tags || []).includes('en:waters') && (sugar || 0) === 0 && kj < 5;
      grade = water ? 'a' : score <= 1 ? 'b' : score <= 5 ? 'c' : score <= 9 ? 'd' : 'e';
    } else {
      grade = score <= -1 ? 'a' : score <= 2 ? 'b' : score <= 10 ? 'c' : score <= 18 ? 'd' : 'e';
    }
    return { grade, score };
  }

  function additiveCode(tag) {
    return String(tag).replace(/^en:/, '').toLowerCase();
  }
  function additiveConcern(tag) {
    const code = additiveCode(tag).replace(/[^a-z0-9]/g, '');
    const base = code.replace(/^(e\d+)[a-z]*$/, '$1');
    if (HIGH[code] || HIGH[base]) return { level: 'high', why: HIGH[code] || HIGH[base] };
    if (MODERATE[code] || MODERATE[base]) return { level: 'moderate', why: MODERATE[code] || MODERATE[base] };
    return { level: 'low', why: '' };
  }

  function healthScore(p) {
    const parts = [];

    // 1. Nutrition
    let grade = String(p.nutriscore_grade || p.nutrition_grades || '').toLowerCase();
    let source = 'official';
    if (!GRADE_BASE[grade]) {
      const est = estimateNutriScore(p);
      grade = est ? est.grade : null;
      source = est ? 'estimated' : null;
    }
    const base = grade ? GRADE_BASE[grade] : null;
    parts.push({
      key: 'nutrition',
      label: 'Nutrition',
      value: base,
      max: 5,
      text: grade
        ? `Nutri-Score ${grade.toUpperCase()}${source === 'estimated' ? ' (estimated from the nutrition table)' : ''}`
        : 'No nutrition table available',
    });

    // 2. Processing
    const nova = num(p.nova_group);
    const novaAdj = nova ? NOVA_ADJ[nova] ?? 0 : 0;
    const novaText = {
      1: 'Unprocessed or minimally processed',
      2: 'Processed culinary ingredient',
      3: 'Processed food',
      4: 'Ultra-processed food',
    }[nova] || 'Processing level unknown';
    parts.push({ key: 'processing', label: 'Processing', adj: novaAdj, text: nova ? `NOVA ${nova}: ${novaText}` : novaText });

    // 3. Additives
    const tags = p.additives_tags || [];
    let addAdj = 0;
    let high = 0;
    let mod = 0;
    for (const t of tags) {
      const c = additiveConcern(t);
      if (c.level === 'high') { addAdj -= 0.5; high++; }
      if (c.level === 'moderate') { addAdj -= 0.25; mod++; }
    }
    addAdj = Math.max(addAdj, -1.5);
    parts.push({
      key: 'additives',
      label: 'Additives',
      adj: addAdj,
      text: !tags.length
        ? 'No additives listed'
        : `${tags.length} additive${tags.length > 1 ? 's' : ''}` +
          (high || mod ? `, ${high ? high + ' high concern' : ''}${high && mod ? ', ' : ''}${mod ? mod + ' moderate concern' : ''}` : ', none of concern'),
    });

    if (base == null) return { score: null, parts, verdict: 'Not enough data to score' };
    let score = base + novaAdj + addAdj;
    score = Math.min(5, Math.max(0.5, Math.round(score * 2) / 2));
    const verdict =
      score >= 4.5 ? 'Excellent choice' :
      score >= 3.5 ? 'Good choice' :
      score >= 2.5 ? 'Fine in moderation' :
      score >= 1.5 ? 'Eat only occasionally' : 'Best avoided';
    return { score, parts, verdict };
  }

  const api = { healthScore, estimateNutriScore, additiveConcern, additiveCode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Score = api;
})(typeof self !== 'undefined' ? self : this);
