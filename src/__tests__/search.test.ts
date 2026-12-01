import assert from 'node:assert/strict';
import { test } from 'node:test';

import { search, type SearchArgs } from '../catalog/search.js';

/**
 * The query from the brief, as the assistant should translate it:
 * "Find me a walnut sideboard under 180 cm wide for under $4,000."
 */
const DEMO_QUERY: SearchArgs = {
  category: ['sideboard'],
  materials: ['walnut'],
  max_width_cm: 180,
  price_max: 4000
};

function ids(args: SearchArgs, limit = 25): string[] {
  return search({ ...args, limit }, 25).hits.map(h => h.piece.id);
}

test('the demo query returns the pieces that actually fit', () => {
  const found = ids(DEMO_QUERY);

  for (const expected of ['fenwick-sideboard', 'kestrel-low-sideboard', 'drava-sideboard', 'brecon-trade-sideboard-walnut']) {
    assert.ok(found.includes(expected), `expected ${expected} in results`);
  }
});

test('a credenza is offered for a sideboard search, and the response says so', () => {
  const result = search({ ...DEMO_QUERY, limit: 25 }, 25);

  assert.ok(result.hits.some(h => h.piece.id === 'linnea-credenza'));
  assert.deepEqual(result.applied.expanded_categories, ['credenza']);
});

test('every returned piece is within the stated constraints', () => {
  for (const hit of search({ ...DEMO_QUERY, limit: 25 }, 25).hits) {
    const { width_cm } = hit.piece.dimensions;
    if (width_cm !== null) assert.ok(width_cm <= 180, `${hit.piece.id} is ${width_cm} cm wide`);

    if (!hit.piece.price.on_request && hit.piece.price.amount !== null && hit.piece.price.currency === 'USD') {
      assert.ok(hit.piece.price.amount <= 4000, `${hit.piece.id} costs ${hit.piece.price.amount}`);
    }

    assert.ok(hit.piece.materials.includes('walnut'), `${hit.piece.id} is not walnut`);
  }
});

test('a listing with no published width is surfaced, flagged rather than dropped', () => {
  const result = search({ ...DEMO_QUERY, limit: 25 }, 25);
  const partial = result.hits.find(h => h.piece.id === 'marchetti-credenza-1962');

  assert.ok(partial, 'the Marchetti credenza should still be offered');
  assert.equal(partial.dimension_confidence, 'partial');
  assert.ok(
    partial.caveats.some(c => c.includes('did not publish')),
    'the caveat should say what the gallery left out'
  );
});

test('include_partial_dimensions: false drops it, for a hard constraint', () => {
  const strict = ids({ ...DEMO_QUERY, include_partial_dimensions: false });
  assert.ok(!strict.includes('marchetti-credenza-1962'));
});

test('a price-on-request listing is kept and flagged, not treated as over budget', () => {
  const hit = search({ ...DEMO_QUERY, limit: 25 }, 25).hits.find(h => h.piece.id === 'ferrier-enfilade');

  assert.ok(hit, 'price-on-request listings should still appear');
  assert.ok(hit.caveats.some(c => c.includes('price on request')));

  const strict = ids({ ...DEMO_QUERY, include_price_on_request: false });
  assert.ok(!strict.includes('ferrier-enfilade'));
});

test('sold pieces are excluded by default and available on request', () => {
  assert.ok(!ids(DEMO_QUERY).includes('senna-sideboard'));

  const withSold = ids({
    ...DEMO_QUERY,
    availability: ['in_stock', 'made_to_order', 'one_of_a_kind_available', 'sold']
  });
  assert.ok(withSold.includes('senna-sideboard'));
});

test('pieces that miss a single constraint are excluded but reported as relaxations', () => {
  const result = search({ ...DEMO_QUERY, limit: 25 }, 25);
  const found = result.hits.map(h => h.piece.id);

  // 188 cm — too wide. 4,650 — over budget.
  assert.ok(!found.includes('harrow-sideboard'));
  assert.ok(!found.includes('oakley-credenza'));

  assert.ok(result.relaxations.length > 0, 'a near miss should produce a relaxation');
  for (const relaxation of result.relaxations) {
    assert.ok(relaxation.additional_matches > 0, 'a relaxation with nothing behind it should not be offered');
  }

  const widened = result.relaxations.find(r => r.suggested_args.max_width_cm !== undefined);
  assert.ok(widened, 'widening the width limit should be suggested');
  assert.equal(widened.suggested_args.max_width_cm, 200);
});

test('applying a suggested relaxation reaches the piece it promised', () => {
  const result = search({ ...DEMO_QUERY, limit: 25 }, 25);
  const widened = result.relaxations.find(r => r.suggested_args.max_width_cm !== undefined)!;

  const after = ids({ ...DEMO_QUERY, ...widened.suggested_args });
  assert.ok(after.includes('harrow-sideboard'), 'the 188 cm piece should appear once the limit moves');
});

test('wrong material is excluded even when size and budget fit', () => {
  // Teak, 165 cm, $3,400 — right on everything except the wood.
  assert.ok(!ids(DEMO_QUERY).includes('tiber-credenza'));

  const relaxed = ids({ ...DEMO_QUERY, materials: ['walnut', 'teak'] });
  assert.ok(relaxed.includes('tiber-credenza'));
});

test('relevance puts a piece that uses the wall above one that under-fills it', () => {
  const hits = search({ ...DEMO_QUERY, limit: 25 }, 25).hits;
  const fenwick = hits.findIndex(h => h.piece.id === 'fenwick-sideboard');
  const kestrel = hits.findIndex(h => h.piece.id === 'kestrel-low-sideboard');

  assert.ok(fenwick !== -1 && kestrel !== -1);
  assert.ok(fenwick < kestrel, '164 cm against a 180 cm limit should rank above 152 cm');
});

test('why_it_fits names the constraints the designer gave', () => {
  const hit = search({ ...DEMO_QUERY, limit: 25 }, 25).hits.find(h => h.piece.id === 'fenwick-sideboard')!;

  assert.match(hit.why_it_fits, /walnut/i);
  assert.match(hit.why_it_fits, /164 cm wide/);
  assert.match(hit.why_it_fits, /16 cm under the limit/);
  assert.match(hit.why_it_fits, /\$3,450/);
});

test('pagination walks the catalog without repeating or skipping', () => {
  const first = search({ limit: 5 }, 12);
  assert.equal(first.hits.length, 5);
  assert.ok(first.next_cursor);

  const second = search({ limit: 5, cursor: first.next_cursor! }, 12);
  assert.equal(second.hits.length, 5);

  const overlap = new Set(first.hits.map(h => h.piece.id));
  for (const hit of second.hits) assert.ok(!overlap.has(hit.piece.id), `${hit.piece.id} appeared twice`);
  assert.equal(first.total_matches, second.total_matches);
});

test('limit is capped so a caller cannot blow the context window', () => {
  const result = search({ limit: 500 }, 12);
  assert.ok(result.hits.length <= 12);
});

test('a malformed cursor falls back to the first page instead of throwing', () => {
  const result = search({ limit: 3, cursor: 'not-a-cursor' }, 12);
  assert.equal(result.hits.length, 3);
});

test('non-USD listings are converted before the budget is applied', () => {
  // 3,600 GBP is about 4,572 USD, so a 4,000 ceiling must exclude it.
  const underBudget = search({ price_max: 4000, limit: 100 }, 100).hits;
  for (const hit of underBudget) {
    if (hit.piece.price.currency === 'GBP' && hit.piece.price.amount !== null) {
      assert.ok(hit.piece.price.amount * 1.27 <= 4000, `${hit.piece.id} is over budget once converted`);
    }
  }
});

test('dimension constraints on other axes are enforced', () => {
  for (const hit of search({ max_height_cm: 75, max_depth_cm: 42, limit: 100 }, 100).hits) {
    const { height_cm, depth_cm } = hit.piece.dimensions;
    if (height_cm !== null) assert.ok(height_cm <= 75);
    if (depth_cm !== null) assert.ok(depth_cm <= 42);
  }
});

test('a distributor can search only their own inventory', () => {
  const own = search({ owner_account_id: 'acct_brecon_trade', limit: 50 }, 50);
  assert.ok(own.total_matches >= 1);
  for (const hit of own.hits) assert.equal(hit.piece.owner_account_id, 'acct_brecon_trade');
});

test('an impossible query returns nothing but still says what would help', () => {
  const result = search({ category: ['sideboard'], materials: ['walnut'], max_width_cm: 60, price_max: 200 }, 12);

  assert.equal(result.hits.length, 0);
  assert.equal(result.total_matches, 0);
  assert.ok(result.relaxations.length > 0, 'a dead end is exactly when relaxations matter');
});
