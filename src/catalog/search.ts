import type { Availability, Piece } from './types.js';
import { allPieces } from './store.js';

/**
 * Search over the catalog.
 *
 * Two decisions here are worth flagging, because they are the difference
 * between a search tool an assistant can hold a conversation with and one that
 * dead-ends:
 *
 * 1. A listing with a missing width is not silently dropped from a
 *    "under 180 cm" search. It comes back with
 *    `dimension_confidence: 'partial'` so the assistant can say "this one
 *    might fit, the gallery didn't publish a width". A designer would rather
 *    see that than lose the piece.
 *
 * 2. Every search computes what would happen if one constraint were loosened,
 *    and returns those counts. Three hits and "6 more at 195 cm" is a usable
 *    answer. Three hits and nothing else is a conversation that stops.
 */

/** Mock FX rates. The real integration reads these from the platform. */
const FX_TO_USD: Record<string, number> = { USD: 1, EUR: 1.09, GBP: 1.27 };

function toUsd(amount: number | null, currency: string): number | null {
  if (amount === null) return null;
  const rate = FX_TO_USD[currency];
  return rate === undefined ? null : Math.round(amount * rate);
}

/**
 * Categories a designer treats as interchangeable. Someone asking for a
 * sideboard will look at a credenza; they will not look at a bookshelf.
 * Expansions are reported back in the response so the assistant can say what
 * it widened.
 */
const CATEGORY_NEIGHBOURS: Record<string, string[]> = {
  sideboard: ['credenza'],
  credenza: ['sideboard'],
  console: ['console table'],
  'dining chair': ['side chair'],
  armchair: ['lounge chair'],
  'lounge chair': ['armchair']
};

/** Woods a designer would consider against each other on colour and grain. */
const MATERIAL_NEIGHBOURS: Record<string, string[]> = {
  walnut: ['teak', 'rosewood', 'elm', 'cherry'],
  'white oak': ['ash', 'oak', 'elm'],
  oak: ['white oak', 'ash'],
  teak: ['walnut', 'rosewood'],
  travertine: ['marble', 'limestone'],
  marble: ['travertine'],
  brass: ['patinated brass', 'bronze'],
  bouclé: ['shearling', 'linen'],
  linen: ['cotton', 'bouclé']
};

export type DimensionConfidence = 'exact' | 'partial';

export interface SearchArgs {
  query?: string;
  category?: string[];
  materials?: string[];
  maker?: string;
  period?: string[];
  location?: string;
  min_width_cm?: number;
  max_width_cm?: number;
  min_depth_cm?: number;
  max_depth_cm?: number;
  min_height_cm?: number;
  max_height_cm?: number;
  price_min?: number;
  price_max?: number;
  availability?: Availability[];
  include_partial_dimensions?: boolean;
  include_price_on_request?: boolean;
  owner_account_id?: string;
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'width_asc' | 'width_desc';
  limit?: number;
  cursor?: string;
}

export interface SearchHit {
  piece: Piece;
  score: number;
  dimension_confidence: DimensionConfidence;
  why_it_fits: string;
  caveats: string[];
}

export interface Relaxation {
  label: string;
  suggested_args: Partial<SearchArgs>;
  additional_matches: number;
}

export interface SearchResult {
  hits: SearchHit[];
  total_matches: number;
  next_cursor: string | null;
  relaxations: Relaxation[];
  applied: {
    filters: Record<string, unknown>;
    expanded_categories: string[];
    excluded_by_default: string[];
  };
}

const AVAILABILITY_RANK: Record<Availability, number> = {
  in_stock: 3,
  one_of_a_kind_available: 2,
  made_to_order: 1,
  sold: 0
};

function norm(value: string): string {
  return value.toLowerCase().trim();
}

function expandCategories(input: string[] | undefined): { set: Set<string>; added: string[] } {
  if (!input || input.length === 0) return { set: new Set(), added: [] };
  const set = new Set<string>();
  const added: string[] = [];
  for (const raw of input) {
    const c = norm(raw);
    set.add(c);
    for (const neighbour of CATEGORY_NEIGHBOURS[c] ?? []) {
      if (!set.has(neighbour)) {
        set.add(neighbour);
        added.push(neighbour);
      }
    }
  }
  return { set, added };
}

function textMatches(piece: Piece, query: string): boolean {
  const haystack = [
    piece.title,
    piece.maker,
    piece.category,
    piece.period,
    piece.description,
    piece.finish ?? '',
    ...piece.materials,
    ...piece.tags,
    piece.gallery.name,
    piece.gallery.city
  ]
    .join(' ')
    .toLowerCase();
  // Every word of the query has to appear somewhere. Short and predictable
  // beats clever here: the assistant has already turned the sentence into
  // structured filters, and this is only catching what the filters missed.
  return norm(query)
    .split(/\s+/)
    .filter(w => w.length > 2)
    .every(word => haystack.includes(word));
}

interface MatchOutcome {
  matched: boolean;
  dimension_confidence: DimensionConfidence;
  caveats: string[];
}

function matches(piece: Piece, args: SearchArgs): MatchOutcome {
  const caveats: string[] = [];
  let confidence: DimensionConfidence = 'exact';

  const { set: categorySet } = expandCategories(args.category);
  if (categorySet.size > 0 && !categorySet.has(norm(piece.category))) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  if (args.materials && args.materials.length > 0) {
    const wanted = args.materials.map(norm);
    const have = piece.materials.map(norm);
    if (!wanted.some(w => have.includes(w))) {
      return { matched: false, dimension_confidence: 'exact', caveats: [] };
    }
    const primary = have[0];
    if (primary !== undefined && !wanted.includes(primary)) {
      caveats.push(`${piece.materials[0]} is the primary material; ${piece.materials.filter(m => wanted.includes(norm(m))).join(', ')} is secondary`);
    }
  }

  if (args.maker && !norm(piece.maker).includes(norm(args.maker))) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  if (args.period && args.period.length > 0 && !args.period.map(norm).includes(norm(piece.period))) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  if (args.location) {
    const where = `${piece.gallery.city} ${piece.gallery.country}`.toLowerCase();
    if (!where.includes(norm(args.location))) {
      return { matched: false, dimension_confidence: 'exact', caveats: [] };
    }
  }

  if (args.owner_account_id && piece.owner_account_id !== args.owner_account_id) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  // Dimensions. A constrained axis with no published value makes the listing
  // a "partial" match rather than a miss, unless the caller opts out.
  const includePartial = args.include_partial_dimensions !== false;
  const axes: Array<[number | null | undefined, number | undefined, number | undefined, string]> = [
    [piece.dimensions.width_cm, args.min_width_cm, args.max_width_cm, 'width'],
    [piece.dimensions.depth_cm, args.min_depth_cm, args.max_depth_cm, 'depth'],
    [piece.dimensions.height_cm, args.min_height_cm, args.max_height_cm, 'height']
  ];

  for (const [value, min, max, axis] of axes) {
    const constrained = min !== undefined || max !== undefined;
    if (!constrained) continue;
    if (value === null || value === undefined) {
      if (!includePartial) return { matched: false, dimension_confidence: 'exact', caveats: [] };
      confidence = 'partial';
      caveats.push(`gallery did not publish a ${axis}${piece.dimensions.as_published ? ` (listed as "${piece.dimensions.as_published}")` : ''}`);
      continue;
    }
    if (min !== undefined && value < min) return { matched: false, dimension_confidence: 'exact', caveats: [] };
    if (max !== undefined && value > max) return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  // Price. Compared in USD; listings without a public price are kept unless
  // the caller opts out, because "price on request" is not "too expensive".
  const priceConstrained = args.price_min !== undefined || args.price_max !== undefined;
  const usd = toUsd(piece.price.amount, piece.price.currency);
  if (priceConstrained) {
    if (piece.price.on_request || usd === null) {
      if (args.include_price_on_request === false) {
        return { matched: false, dimension_confidence: 'exact', caveats: [] };
      }
      caveats.push('price on request — budget fit unconfirmed');
    } else {
      if (args.price_min !== undefined && usd < args.price_min) return { matched: false, dimension_confidence: 'exact', caveats: [] };
      if (args.price_max !== undefined && usd > args.price_max) return { matched: false, dimension_confidence: 'exact', caveats: [] };
      if (piece.price.currency !== 'USD') {
        caveats.push(`listed at ${piece.price.amount} ${piece.price.currency}, about $${usd} at today's rate`);
      }
    }
  }

  // Availability. 'sold' is excluded unless asked for: a shortlist of pieces
  // the client cannot buy is not a shortlist.
  const wantedAvailability = args.availability ?? (['in_stock', 'made_to_order', 'one_of_a_kind_available'] as Availability[]);
  if (!wantedAvailability.includes(piece.availability)) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  if (args.query && !textMatches(piece, args.query)) {
    return { matched: false, dimension_confidence: 'exact', caveats: [] };
  }

  return { matched: true, dimension_confidence: confidence, caveats };
}

function scoreOf(piece: Piece, args: SearchArgs, confidence: DimensionConfidence): number {
  let score = 0;

  if (args.materials && args.materials.length > 0) {
    const wanted = args.materials.map(norm);
    const have = piece.materials.map(norm);
    const primaryHit = have[0] !== undefined && wanted.includes(have[0]);
    score += primaryHit ? 40 : 22;
    score += have.filter(m => wanted.includes(m)).length * 4;
  }

  // Reward using the available space without exceeding it: a 164 cm piece
  // against a 180 cm wall scores above a 120 cm one, which would read as
  // undersized in the room.
  if (args.max_width_cm !== undefined && piece.dimensions.width_cm) {
    const ratio = piece.dimensions.width_cm / args.max_width_cm;
    score += Math.max(0, 20 - Math.abs(0.9 - ratio) * 60);
  }

  const usd = toUsd(piece.price.amount, piece.price.currency);
  if (args.price_max !== undefined && usd !== null) {
    const ratio = usd / args.price_max;
    // Slight preference for pieces that leave budget headroom, without
    // pushing the cheapest thing in the catalogue to the top.
    score += Math.max(0, 14 - Math.abs(0.8 - ratio) * 30);
  }

  score += AVAILABILITY_RANK[piece.availability] * 5;
  if (confidence === 'exact') score += 8;
  if (!piece.price.on_request) score += 4;
  if (piece.condition === 'new' || piece.condition === 'restored' || piece.condition === 'vintage_excellent') score += 2;

  return Math.round(score * 100) / 100;
}

function whyItFits(piece: Piece, args: SearchArgs): string {
  const parts: string[] = [];

  if (args.materials?.length) {
    const wanted = args.materials.map(norm);
    const hit = piece.materials.filter(m => wanted.includes(norm(m)));
    if (hit.length > 0) {
      const primary = norm(piece.materials[0] ?? '') === norm(hit[0] ?? '');
      parts.push(primary ? `solid ${hit[0]}` : `${hit.join(' and ')} on a ${piece.materials[0]} carcass`);
    }
  }

  if (args.max_width_cm !== undefined) {
    if (piece.dimensions.width_cm) {
      const spare = args.max_width_cm - piece.dimensions.width_cm;
      parts.push(`${piece.dimensions.width_cm} cm wide, ${spare} cm under the limit`);
    } else {
      parts.push('width not published');
    }
  }

  if (args.price_max !== undefined) {
    const usd = toUsd(piece.price.amount, piece.price.currency);
    if (usd !== null) parts.push(`$${usd.toLocaleString('en-US')}`);
    else parts.push('price on request');
  }

  if (piece.availability === 'in_stock') {
    parts.push(piece.quantity_available && piece.quantity_available > 1 ? `${piece.quantity_available} in stock` : 'in stock');
  } else if (piece.availability === 'made_to_order' && piece.lead_time_weeks) {
    parts.push(`made to order, ${piece.lead_time_weeks} weeks`);
  } else if (piece.availability === 'one_of_a_kind_available') {
    parts.push('single piece available');
  }

  if (parts.length === 0) parts.push(`${piece.category} from ${piece.gallery.name}`);
  const sentence = parts.join('; ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function countMatching(args: SearchArgs): Set<string> {
  const ids = new Set<string>();
  for (const piece of allPieces()) {
    if (matches(piece, args).matched) ids.add(piece.id);
  }
  return ids;
}

function relaxationsFor(args: SearchArgs, matchedIds: Set<string>): Relaxation[] {
  const candidates: Array<{ label: string; patch: Partial<SearchArgs> }> = [];

  if (args.max_width_cm !== undefined) {
    const widened = roundTo(args.max_width_cm * 1.1, 5);
    candidates.push({ label: `widen to ${widened} cm`, patch: { max_width_cm: widened } });
  }

  if (args.price_max !== undefined) {
    const raised = roundTo(args.price_max * 1.2, 50);
    candidates.push({ label: `raise budget to $${raised.toLocaleString('en-US')}`, patch: { price_max: raised } });
  }

  if (args.materials?.length) {
    const neighbours = new Set<string>(args.materials.map(norm));
    for (const m of args.materials.map(norm)) {
      for (const n of MATERIAL_NEIGHBOURS[m] ?? []) neighbours.add(n);
    }
    if (neighbours.size > args.materials.length) {
      const added = [...neighbours].filter(n => !args.materials!.map(norm).includes(n));
      candidates.push({
        label: `include similar materials (${added.join(', ')})`,
        patch: { materials: [...neighbours] }
      });
    }
  }

  const wantedAvailability = args.availability ?? (['in_stock', 'made_to_order', 'one_of_a_kind_available'] as Availability[]);
  if (!wantedAvailability.includes('sold')) {
    candidates.push({
      label: 'include sold pieces (galleries often take a commission for a close variant)',
      patch: { availability: [...wantedAvailability, 'sold'] }
    });
  }

  if (args.category?.length) {
    candidates.push({ label: 'drop the category filter', patch: { category: undefined } });
  }

  const out: Relaxation[] = [];
  for (const candidate of candidates) {
    const relaxed = countMatching({ ...args, ...candidate.patch, cursor: undefined, limit: undefined });
    let extra = 0;
    for (const id of relaxed) if (!matchedIds.has(id)) extra++;
    if (extra > 0) {
      out.push({ label: candidate.label, suggested_args: candidate.patch, additional_matches: extra });
    }
  }

  return out.sort((a, b) => b.additional_matches - a.additional_matches).slice(0, 3);
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { offset?: number };
    return typeof parsed.offset === 'number' && parsed.offset >= 0 ? parsed.offset : 0;
  } catch {
    return 0;
  }
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url');
}

export function search(args: SearchArgs, maxPageSize: number): SearchResult {
  const limit = Math.min(Math.max(args.limit ?? 8, 1), maxPageSize);
  const offset = decodeCursor(args.cursor);

  const hits: SearchHit[] = [];
  for (const piece of allPieces()) {
    const outcome = matches(piece, args);
    if (!outcome.matched) continue;
    hits.push({
      piece,
      score: scoreOf(piece, args, outcome.dimension_confidence),
      dimension_confidence: outcome.dimension_confidence,
      why_it_fits: whyItFits(piece, args),
      caveats: outcome.caveats
    });
  }

  const sort = args.sort ?? 'relevance';
  hits.sort((a, b) => {
    switch (sort) {
      case 'price_asc':
        return (toUsd(a.piece.price.amount, a.piece.price.currency) ?? Infinity) - (toUsd(b.piece.price.amount, b.piece.price.currency) ?? Infinity);
      case 'price_desc':
        return (toUsd(b.piece.price.amount, b.piece.price.currency) ?? -Infinity) - (toUsd(a.piece.price.amount, a.piece.price.currency) ?? -Infinity);
      case 'width_asc':
        return (a.piece.dimensions.width_cm ?? Infinity) - (b.piece.dimensions.width_cm ?? Infinity);
      case 'width_desc':
        return (b.piece.dimensions.width_cm ?? -Infinity) - (a.piece.dimensions.width_cm ?? -Infinity);
      default:
        return b.score - a.score || a.piece.title.localeCompare(b.piece.title);
    }
  });

  const matchedIds = new Set(hits.map(h => h.piece.id));
  const page = hits.slice(offset, offset + limit);
  const { added } = expandCategories(args.category);

  const excludedByDefault: string[] = [];
  if (!(args.availability ?? []).includes('sold')) excludedByDefault.push('sold listings');
  if (args.include_price_on_request === false) excludedByDefault.push('price-on-request listings');
  if (args.include_partial_dimensions === false) excludedByDefault.push('listings with unpublished dimensions');

  return {
    hits: page,
    total_matches: hits.length,
    next_cursor: offset + limit < hits.length ? encodeCursor(offset + limit) : null,
    relaxations: relaxationsFor(args, matchedIds),
    applied: {
      filters: Object.fromEntries(
        Object.entries(args).filter(([k, v]) => v !== undefined && k !== 'cursor' && k !== 'limit')
      ),
      expanded_categories: added,
      excluded_by_default: excludedByDefault
    }
  };
}

export const __testing = { toUsd, matches, expandCategories };
