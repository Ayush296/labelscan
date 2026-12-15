// Allergy profile and matching against a product.
// A product is checked two ways: the allergen tags Open Food Facts records,
// and words in the ingredient list (for products whose allergen data is missing).

export const ALLERGENS = [
  { id: 'gluten', label: 'Gluten', hint: 'Wheat, barley, rye, oats', tags: ['en:gluten'],
    words: ['gluten', 'wheat', 'barley', 'rye', 'spelt', 'maida', 'atta', 'semolina', 'sooji', 'suji', 'durum', 'malt', 'couscous', 'bulgur', 'seitan', 'triticale'] },
  { id: 'milk', label: 'Milk', hint: 'Lactose, whey, butter, ghee, paneer', tags: ['en:milk'],
    words: ['milk', 'lactose', 'whey', 'casein', 'caseinate', 'butter', 'cream', 'cheese', 'ghee', 'paneer', 'curd', 'yogurt', 'yoghurt', 'khoya', 'buttermilk', 'milk solids'],
    not: ['cocoa butter', 'peanut butter', 'shea butter', 'nut butter', 'coconut milk', 'coconut cream', 'almond milk', 'soy milk', 'soya milk', 'oat milk', 'rice milk', 'cream of tartar'] },
  { id: 'eggs', label: 'Eggs', hint: 'Egg, albumen', tags: ['en:eggs'], words: ['egg', 'eggs', 'albumen', 'albumin', 'ovalbumin', 'mayonnaise'] },
  { id: 'peanuts', label: 'Peanuts', hint: 'Groundnuts', tags: ['en:peanuts'], words: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'arachis'] },
  { id: 'nuts', label: 'Tree nuts', hint: 'Almond, cashew, hazelnut, walnut', tags: ['en:nuts'],
    words: ['almond', 'almonds', 'cashew', 'cashews', 'hazelnut', 'hazelnuts', 'walnut', 'walnuts', 'pistachio', 'pistachios', 'pecan', 'pecans', 'macadamia', 'brazil nut', 'pine nut', 'badam', 'kaju', 'praline', 'marzipan'] },
  { id: 'soy', label: 'Soy', hint: 'Soya, soybean, tofu', tags: ['en:soybeans'], words: ['soy', 'soya', 'soybean', 'soybeans', 'tofu', 'edamame', 'miso', 'tempeh'] },
  { id: 'sesame', label: 'Sesame', hint: 'Sesame seeds, tahini, til', tags: ['en:sesame-seeds'], words: ['sesame', 'tahini', 'til', 'gingelly'] },
  { id: 'fish', label: 'Fish', hint: 'Tuna, salmon, anchovy', tags: ['en:fish'], words: ['fish', 'tuna', 'salmon', 'anchovy', 'anchovies', 'cod', 'sardine', 'sardines', 'mackerel', 'pollock'] },
  { id: 'crustaceans', label: 'Shellfish', hint: 'Prawn, shrimp, crab, lobster', tags: ['en:crustaceans'], words: ['prawn', 'prawns', 'shrimp', 'shrimps', 'crab', 'lobster', 'crayfish', 'krill'] },
  { id: 'molluscs', label: 'Molluscs', hint: 'Squid, mussels, oysters', tags: ['en:molluscs'], words: ['squid', 'mussel', 'mussels', 'oyster', 'oysters', 'clam', 'clams', 'octopus', 'scallop', 'scallops'] },
  { id: 'mustard', label: 'Mustard', hint: 'Mustard seeds and oil', tags: ['en:mustard'], words: ['mustard'] },
  { id: 'celery', label: 'Celery', hint: 'Celery, celeriac', tags: ['en:celery'], words: ['celery', 'celeriac'] },
  { id: 'sulphites', label: 'Sulphites', hint: 'E220 to E228', tags: ['en:sulphur-dioxide-and-sulphites'],
    words: ['sulphite', 'sulphites', 'sulfite', 'sulfites', 'sulphur dioxide', 'sulfur dioxide', 'metabisulphite', 'metabisulfite'],
    additives: ['en:e220', 'en:e221', 'en:e222', 'en:e223', 'en:e224', 'en:e225', 'en:e226', 'en:e227', 'en:e228'] },
  { id: 'lupin', label: 'Lupin', hint: 'Lupin flour', tags: ['en:lupin'], words: ['lupin', 'lupine'] },
];

const KEY = 'trubite.allergies.v1';
export function loadProfile() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY)) || {};
    return { ids: p.ids || [], custom: p.custom || [], diet: p.diet || '' };
  } catch { return { ids: [], custom: [], diet: '' }; }
}
export function saveProfile(p) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch {}
}
export const profileIsSet = (p) => p.ids.length > 0 || p.custom.length > 0 || !!p.diet;

const clean = (s) => ' ' + String(s || '').toLowerCase().replace(/_/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
const hasWord = (text, w) => text.includes(' ' + w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ');

// Returns { contains: [{label, why}], traces: [{label}], diet: string|null, noData: bool }
export function checkProduct(p, profile) {
  const out = { contains: [], traces: [], diet: null, noData: false };
  const text = clean(p.ingredients_text_en || p.ingredients_text);
  const allergenTags = p.allergens_tags || [];
  const traceTags = p.traces_tags || [];
  const additives = p.additives_tags || [];
  out.noData = text.trim() === '' && !allergenTags.length;

  for (const a of ALLERGENS.filter((x) => profile.ids.includes(x.id))) {
    const tagHit = a.tags.some((t) => allergenTags.includes(t));
    const t = (a.not || []).reduce((acc, n) => acc.replaceAll(' ' + n + ' ', ' '), text);
    const word = a.words.find((w) => hasWord(t, w));
    const add = (a.additives || []).find((t) => additives.includes(t));
    if (tagHit || word || add) {
      out.contains.push({ label: a.label, why: word && !tagHit ? `“${word}” in the ingredients` : add ? add.replace('en:', '').toUpperCase() : '' });
    } else if (a.tags.some((t) => traceTags.includes(t))) {
      out.traces.push({ label: a.label });
    }
  }
  for (const w of profile.custom) {
    if (hasWord(text, w)) out.contains.push({ label: w.charAt(0).toUpperCase() + w.slice(1), why: 'in the ingredients' });
  }
  const ia = p.ingredients_analysis_tags || [];
  if (profile.diet === 'vegetarian' && ia.includes('en:non-vegetarian')) out.diet = 'Not vegetarian';
  if (profile.diet === 'vegan' && ia.includes('en:non-vegan')) out.diet = 'Not vegan';
  if (profile.diet === 'vegan' && !out.diet && ia.includes('en:maybe-vegan')) out.diet = 'May not be vegan';
  if (profile.diet === 'vegetarian' && !out.diet && ia.includes('en:maybe-vegetarian')) out.diet = 'May not be vegetarian';
  return out;
}
