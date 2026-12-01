import { config } from '../config.js';
import type { Piece } from '../catalog/types.js';
import type { SearchHit, SearchResult } from '../catalog/search.js';

/**
 * Everything about the shape of a tool result is a context-window decision.
 *
 * A search for ten pieces must not return ten full listings: description,
 * specs, three image URLs and provenance for each would be several thousand
 * tokens the assistant then cannot spend on the conversation. So search
 * returns one line per piece and the fields a designer decides on -- width,
 * price, availability, why it fits -- and `get_piece` returns the rest for the
 * one or two pieces that survive.
 */

const CURRENCY_SYMBOL: Record<string, string> = { USD: '$', EUR: '€', GBP: '£' };

export function priceDisplay(piece: Piece): string {
  if (piece.price.on_request || piece.price.amount === null) return 'price on request';
  const symbol = CURRENCY_SYMBOL[piece.price.currency] ?? `${piece.price.currency} `;
  return `${symbol}${piece.price.amount.toLocaleString('en-US')}`;
}

export function dimensionDisplay(piece: Piece): string {
  const { width_cm, depth_cm, height_cm, as_published } = piece.dimensions;
  const parts: string[] = [];
  if (width_cm !== null) parts.push(`W ${width_cm}`);
  if (depth_cm !== null) parts.push(`D ${depth_cm}`);
  if (height_cm !== null) parts.push(`H ${height_cm}`);
  if (parts.length === 0) return as_published ?? 'dimensions not published';
  const base = `${parts.join(' × ')} cm`;
  const missing = [width_cm === null && 'width', depth_cm === null && 'depth', height_cm === null && 'height'].filter(Boolean);
  return missing.length > 0 ? `${base} (${missing.join(' and ')} not published)` : base;
}

export function availabilityDisplay(piece: Piece): string {
  switch (piece.availability) {
    case 'in_stock':
      return piece.quantity_available && piece.quantity_available > 1 ? `in stock (${piece.quantity_available})` : 'in stock';
    case 'made_to_order':
      return piece.lead_time_weeks ? `made to order, ${piece.lead_time_weeks} wk` : 'made to order';
    case 'one_of_a_kind_available':
      return 'one of a kind, available';
    case 'sold':
      return 'sold';
  }
}

/** One line per hit. Dense on purpose. */
export function hitLine(hit: SearchHit, index: number): string {
  const p = hit.piece;
  const flags: string[] = [];
  if (hit.dimension_confidence === 'partial') flags.push('partial dimensions');
  if (p.owner_account_id) flags.push('own inventory');
  const flagText = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
  return [
    `${index}. ${p.title} — ${p.maker} (${p.gallery.city})`,
    `   ${p.id} · ${p.materials.join(', ')} · ${dimensionDisplay(p)} · ${priceDisplay(p)} · ${availabilityDisplay(p)}${flagText}`,
    `   ${hit.why_it_fits}`,
    ...hit.caveats.map(c => `   note: ${c}`)
  ].join('\n');
}

export function renderSearch(result: SearchResult, query: string | undefined): string {
  const lines: string[] = [];
  const shown = result.hits.length;

  lines.push(
    shown === 0
      ? `No pieces matched${query ? ` "${query}"` : ''} with those constraints.`
      : `${result.total_matches} match${result.total_matches === 1 ? '' : 'es'}, showing ${shown}.`
  );

  if (result.applied.expanded_categories.length > 0) {
    lines.push(`Included related categories: ${result.applied.expanded_categories.join(', ')}.`);
  }
  if (result.applied.excluded_by_default.length > 0) {
    lines.push(`Excluded: ${result.applied.excluded_by_default.join(', ')}.`);
  }

  if (shown > 0) {
    lines.push('');
    result.hits.forEach((hit, i) => lines.push(hitLine(hit, i + 1)));
  }

  if (result.relaxations.length > 0) {
    lines.push('');
    lines.push('If none of these work:');
    for (const r of result.relaxations) {
      lines.push(`  · ${r.label} → ${r.additional_matches} more`);
    }
  }

  if (result.next_cursor) {
    lines.push('');
    lines.push(`More results available — call search_pieces again with cursor="${result.next_cursor}".`);
  }

  return lines.join('\n');
}

export function searchStructured(result: SearchResult): Record<string, unknown> {
  return {
    total_matches: result.total_matches,
    returned: result.hits.length,
    next_cursor: result.next_cursor,
    applied_filters: result.applied.filters,
    expanded_categories: result.applied.expanded_categories,
    excluded_by_default: result.applied.excluded_by_default,
    results: result.hits.map(hit => ({
      id: hit.piece.id,
      title: hit.piece.title,
      maker: hit.piece.maker,
      gallery: hit.piece.gallery.name,
      location: `${hit.piece.gallery.city}, ${hit.piece.gallery.country}`,
      category: hit.piece.category,
      materials: hit.piece.materials,
      period: hit.piece.period,
      width_cm: hit.piece.dimensions.width_cm,
      depth_cm: hit.piece.dimensions.depth_cm,
      height_cm: hit.piece.dimensions.height_cm,
      dimension_confidence: hit.dimension_confidence,
      price_amount: hit.piece.price.amount,
      price_currency: hit.piece.price.currency,
      price_on_request: hit.piece.price.on_request,
      availability: hit.piece.availability,
      lead_time_weeks: hit.piece.lead_time_weeks ?? null,
      is_own_inventory: Boolean(hit.piece.owner_account_id),
      why_it_fits: hit.why_it_fits,
      caveats: hit.caveats
    })),
    relaxations: result.relaxations.map(r => ({
      label: r.label,
      suggested_args: r.suggested_args,
      additional_matches: r.additional_matches
    }))
  };
}

export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * Honours MCP_RESPONSE_MODE so the same tool can be run lean on clients that
 * read structured output and verbose on clients that only read text, without
 * paying for both.
 */
export function toolResult(text: string, structured: Record<string, unknown>): ToolResult {
  switch (config.responseMode) {
    case 'text':
      return { content: [{ type: 'text', text }] };
    case 'structured':
      return { content: [{ type: 'text', text: text.split('\n')[0] ?? '' }], structuredContent: structured };
    default:
      return { content: [{ type: 'text', text }], structuredContent: structured };
  }
}

export function errorResult(message: string, hint?: string): ToolResult {
  const text = hint ? `${message}\n${hint}` : message;
  return { content: [{ type: 'text', text }], isError: true };
}
