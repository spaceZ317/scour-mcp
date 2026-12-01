import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Catalog, Piece } from './types.js';

/**
 * Loads the mock catalog once at startup.
 *
 * In the real platform this module is the seam: swap the file read for the
 * Scour search API and nothing above it changes. Everything downstream works
 * against `Piece`, not against whatever shape the API returns.
 */

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = resolve(here, '../../data/catalog.json');

const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Catalog;

const byId = new Map<string, Piece>(catalog.pieces.map(p => [p.id, p]));

export function allPieces(): readonly Piece[] {
  return catalog.pieces;
}

export function pieceById(id: string): Piece | undefined {
  return byId.get(id);
}

export function catalogMeta(): { pieces: number; galleries: number; generated_at: string } {
  return {
    pieces: catalog.pieces.length,
    galleries: catalog.galleries.length,
    generated_at: catalog.generated_at
  };
}

/** Distinct values, for the `catalog_facets` tool and for validating input. */
export function facets(): {
  categories: string[];
  materials: string[];
  periods: string[];
  makers: string[];
  locations: string[];
} {
  const categories = new Set<string>();
  const materials = new Set<string>();
  const periods = new Set<string>();
  const makers = new Set<string>();
  const locations = new Set<string>();

  for (const p of catalog.pieces) {
    categories.add(p.category);
    for (const m of p.materials) materials.add(m);
    periods.add(p.period);
    makers.add(p.maker);
    locations.add(`${p.gallery.city}, ${p.gallery.country}`);
  }

  const sorted = (s: Set<string>) => [...s].sort((a, b) => a.localeCompare(b));
  return {
    categories: sorted(categories),
    materials: sorted(materials),
    periods: sorted(periods),
    makers: sorted(makers),
    locations: sorted(locations)
  };
}
