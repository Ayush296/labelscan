// Finds healthier products in the same category on Open Food Facts.
import Score from './score.js';

const SEARCH = 'https://world.openfoodfacts.org/api/v2/search';
const FIELDS = 'code,product_name,product_name_en,brands,quantity,image_front_small_url,categories_tags,nutriscore_grade,nova_group,additives_tags,nutriments,countries_tags,allergens_tags,traces_tags,ingredients_text,ingredients_text_en,ingredients_analysis_tags';

// Country of the phone, from its language setting (e.g. en-IN -> en:india)
const COUNTRIES = {
  IN: 'india', US: 'united-states', GB: 'united-kingdom', CA: 'canada', AU: 'australia', NZ: 'new-zealand', IE: 'ireland',
  FR: 'france', DE: 'germany', ES: 'spain', IT: 'italy', NL: 'netherlands', BE: 'belgium', CH: 'switzerland', AT: 'austria',
  PT: 'portugal', SE: 'sweden', NO: 'norway', DK: 'denmark', FI: 'finland', PL: 'poland', MX: 'mexico', BR: 'brazil',
  AE: 'united-arab-emirates', SA: 'saudi-arabia', SG: 'singapore', MY: 'malaysia', ZA: 'south-africa', PK: 'pakistan',
  BD: 'bangladesh', LK: 'sri-lanka', NP: 'nepal', JP: 'japan',
};
export function userCountry() {
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language || ''];
  for (const l of langs) {
    const region = l.split('-')[1]?.toUpperCase();
    if (COUNTRIES[region]) return 'en:' + COUNTRIES[region];
  }
  return null;
}

async function search(params) {
  const q = new URLSearchParams({ fields: FIELDS, page_size: '40', sort_by: 'popularity_key', ...params });
  const res = await fetch(`${SEARCH}?${q}`);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return (await res.json()).products || [];
}

// Grades strictly better than the product's own Nutri-Score
const BETTER = { b: 'a', c: 'a|b', d: 'a|b|c', e: 'a|b|c' };

// skip(product) returns true for products the user can't eat
export async function findAlternatives(p, score, skip = () => false) {
  const cats = (p.categories_tags || []).filter((c) => c.startsWith('en:'));
  if (!cats.length) return [];
  const grade = String(p.nutriscore_grade || '').toLowerCase();
  const country = userCountry();
  const tries = [];
  // Most specific category first, then its parent; local products first.
  for (const cat of cats.slice(-2).reverse()) {
    const base = { categories_tags: cat };
    if (BETTER[grade]) base.nutrition_grades_tags = BETTER[grade];
    if (country) tries.push({ ...base, countries_tags: country });
    tries.push(base);
  }
  const seen = new Set([p.code]);
  const picks = [];
  for (const params of tries.slice(0, 3)) {
    let list;
    try { list = await search(params); } catch { continue; }
    list.forEach((x, i) => {
      if (!x.code || seen.has(x.code) || !(x.product_name || x.product_name_en)) return;
      const s = Score.healthScore(x).score;
      if (s == null || s < score + 1 || skip(x)) return;
      seen.add(x.code);
      picks.push({ p: x, score: s, rank: i });
    });
    if (picks.length >= 6) break;
  }
  return picks.sort((a, b) => b.score - a.score || a.rank - b.rank).slice(0, 8);
}
