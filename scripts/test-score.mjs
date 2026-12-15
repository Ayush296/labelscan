// Quick checks for the health score rules: npm test
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const Score = createRequire(import.meta.url)('../src/score.js');
const s = (p) => Score.healthScore(p).score;

assert.equal(s({ nutriscore_grade: 'a', nova_group: 1, additives_tags: [] }), 5);
assert.equal(s({ nutriscore_grade: 'e', nova_group: 4, additives_tags: ['en:e322'] }), 0.5);
assert.equal(s({ nutriscore_grade: 'b', nova_group: 4, additives_tags: ['en:e150d', 'en:e338', 'en:e950', 'en:e951', 'en:e211'] }), 2);
assert.equal(s({ nutriscore_grade: 'c', nova_group: 3, additives_tags: [] }), 3); // 2.75 rounds to 3
assert.equal(s({}), null);
assert.equal(Score.estimateNutriScore({ nutriments: { 'energy-kcal_100g': 300, sugars_100g: 0.5, 'saturated-fat_100g': 11, salt_100g: 3.2, proteins_100g: 15 } }).grade, 'e');
assert.equal(Score.additiveConcern('en:e250').level, 'high');
assert.equal(Score.additiveConcern('en:e150d').level, 'moderate');
assert.equal(Score.additiveConcern('en:e330').level, 'low');
console.log('All score checks passed');
