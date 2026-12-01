/**
 * Generates data/catalog.json.
 *
 * Run with `npm run seed`. Output is deterministic for a given SEED, so the
 * committed catalog is reproducible and diffs are reviewable.
 *
 * The catalog is a mix of hand-written anchor listings and generated filler.
 * The anchors exist so the demo query in the brief -- "walnut sideboard under
 * 180 cm wide for under $4,000" -- exercises every interesting path: clean
 * matches, a listing with partial dimensions, a price-on-request listing, and
 * near misses just over each constraint so the relaxation logic has something
 * real to suggest. The filler gives the rest of the catalogue enough spread in
 * category, material, period and price that pagination and ranking are not
 * being tested against twelve rows.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Availability, Catalog, Condition, Gallery, Image, Piece } from './types.js';

const SEED = 20261130;

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = rng(SEED);

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}

function pickSome<T>(items: readonly T[], min: number, max: number): T[] {
  const count = min + Math.floor(rand() * (max - min + 1));
  const pool = [...items];
  const out: T[] = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
  }
  return out;
}

function between(min: number, max: number, step = 1): number {
  const span = (max - min) / step;
  return Math.round((min + Math.floor(rand() * (span + 1)) * step) * 100) / 100;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

const GALLERIES: Gallery[] = [
  { id: 'ardmore', name: 'Ardmore Woodshop', city: 'Portland', country: 'US', url: 'https://galleries.scour.mock/ardmore' },
  { id: 'halvard', name: 'Studio Halvard', city: 'Copenhagen', country: 'DK', url: 'https://galleries.scour.mock/halvard' },
  { id: 'bayliss', name: 'Bayliss & Co', city: 'Melbourne', country: 'AU', url: 'https://galleries.scour.mock/bayliss' },
  { id: 'marchetti', name: 'Galleria Marchetti', city: 'Milan', country: 'IT', url: 'https://galleries.scour.mock/marchetti' },
  { id: 'harrow', name: 'Harrow & Vine', city: 'London', country: 'GB', url: 'https://galleries.scour.mock/harrow' },
  { id: 'oakley', name: 'Oakley Modern', city: 'Brooklyn', country: 'US', url: 'https://galleries.scour.mock/oakley' },
  { id: 'senna', name: 'Senna Atelier', city: 'Lisbon', country: 'PT', url: 'https://galleries.scour.mock/senna' },
  { id: 'drava', name: 'Drava Werkstatt', city: 'Vienna', country: 'AT', url: 'https://galleries.scour.mock/drava' },
  { id: 'tiber', name: 'Tiber Collezioni', city: 'Rome', country: 'IT', url: 'https://galleries.scour.mock/tiber' },
  { id: 'kiyomi', name: 'Kiyomi Design', city: 'Kyoto', country: 'JP', url: 'https://galleries.scour.mock/kiyomi' },
  { id: 'lindqvist', name: 'Lindqvist Form', city: 'Stockholm', country: 'SE', url: 'https://galleries.scour.mock/lindqvist' },
  { id: 'cabo', name: 'Taller Cabo', city: 'Mexico City', country: 'MX', url: 'https://galleries.scour.mock/cabo' },
  { id: 'ferrier', name: 'Atelier Ferrier', city: 'Paris', country: 'FR', url: 'https://galleries.scour.mock/ferrier' },
  { id: 'nordhavn', name: 'Nordhavn Supply', city: 'Oslo', country: 'NO', url: 'https://galleries.scour.mock/nordhavn' },
  { id: 'rell', name: 'Rell Studio', city: 'Austin', country: 'US', url: 'https://galleries.scour.mock/rell' },
  { id: 'veldt', name: 'Veldt Collective', city: 'Cape Town', country: 'ZA', url: 'https://galleries.scour.mock/veldt' },
  { id: 'brecon', name: 'Brecon Trade', city: 'Chicago', country: 'US', url: 'https://galleries.scour.mock/brecon' },
  { id: 'sable', name: 'Sable & Stone', city: 'Toronto', country: 'CA', url: 'https://galleries.scour.mock/sable' }
];

const galleryById = new Map(GALLERIES.map(g => [g.id, g]));

function gallery(id: string): Gallery {
  const found = galleryById.get(id);
  if (!found) throw new Error(`unknown gallery: ${id}`);
  return found;
}

function images(id: string, alt: string): Image[] {
  return [
    { url: `https://images.scour.mock/${id}/hero-2400.jpg`, width: 2400, height: 1800, role: 'hero', alt },
    { url: `https://images.scour.mock/${id}/detail-1600.jpg`, width: 1600, height: 1600, role: 'detail', alt: `${alt} — joinery detail` },
    { url: `https://images.scour.mock/${id}/in-situ-2000.jpg`, width: 2000, height: 1333, role: 'in_situ', alt: `${alt} — in situ` }
  ];
}

/**
 * Anchor listings. Comments mark what each one is in the catalogue to prove.
 */
const ANCHORS: Piece[] = [
  // --- Clean matches for the demo query -----------------------------------
  {
    id: 'fenwick-sideboard',
    title: 'Fenwick Sideboard',
    maker: 'Ardmore Woodshop',
    gallery: gallery('ardmore'),
    category: 'sideboard',
    materials: ['walnut', 'brass'],
    finish: 'hand-rubbed oil',
    period: 'Contemporary',
    year: 2024,
    dimensions: { width_cm: 164, depth_cm: 45, height_cm: 78 },
    price: { amount: 3450, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 2,
    condition: 'new',
    quantity_available: 2,
    description:
      'Four-door sideboard in solid black walnut with mitred corners and inset brass pulls. Interior is divided into two adjustable-shelf bays with a felt-lined cutlery drawer on the left.',
    images: images('fenwick-sideboard', 'Fenwick Sideboard in black walnut'),
    specs: {
      construction: 'solid black walnut, frame-and-panel carcass',
      joinery: 'mitred corners, dovetailed drawer boxes',
      back_panel: 'shiplapped walnut',
      hardware: 'solid brass pulls, soft-close hinges',
      weight_kg: '52',
      care: 'oil annually; avoid direct sun'
    },
    tags: ['storage', 'dining room', 'solid wood']
  },
  {
    id: 'linnea-credenza',
    title: 'Linnéa Credenza',
    maker: 'Studio Halvard',
    gallery: gallery('halvard'),
    category: 'credenza',
    materials: ['walnut', 'brass', 'glass'],
    finish: 'matte lacquer',
    period: 'Scandinavian Modern',
    year: 2023,
    dimensions: { width_cm: 176, depth_cm: 42, height_cm: 72 },
    price: { amount: 3900, currency: 'USD', on_request: false },
    availability: 'made_to_order',
    lead_time_weeks: 10,
    condition: 'new',
    description:
      'Low credenza on a slim brass plinth. Two sliding fronts in walnut veneer with a central glazed bay. Made to order in the studio outside Copenhagen; walnut can be substituted for oak at no cost.',
    images: images('linnea-credenza', 'Linnéa Credenza in walnut with brass plinth'),
    specs: {
      construction: 'walnut veneer over birch ply, solid walnut edges',
      joinery: 'lamello, concealed fixings',
      base: 'solid brass plinth, 6 cm',
      weight_kg: '44',
      care: 'damp cloth only'
    },
    tags: ['storage', 'living room', 'made to order']
  },
  {
    id: 'kestrel-low-sideboard',
    title: 'Kestrel Low Sideboard',
    maker: 'Bayliss & Co',
    gallery: gallery('bayliss'),
    category: 'sideboard',
    materials: ['walnut', 'cane'],
    finish: 'satin wax',
    period: 'Contemporary',
    year: 2025,
    dimensions: { width_cm: 152, depth_cm: 40, height_cm: 68 },
    price: { amount: 2780, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 1,
    condition: 'new',
    quantity_available: 1,
    description:
      'Compact sideboard with woven cane fronts over a solid walnut frame. Sized for apartments and narrow hallways; the cane keeps the mass down visually.',
    images: images('kestrel-low-sideboard', 'Kestrel Low Sideboard in walnut and cane'),
    specs: {
      construction: 'solid walnut frame, hand-woven cane panels',
      joinery: 'mortise and tenon',
      weight_kg: '31',
      care: 'mist cane twice yearly to prevent brittleness'
    },
    tags: ['storage', 'hallway', 'small space']
  },
  {
    id: 'drava-sideboard',
    title: 'Drava Sideboard',
    maker: 'Drava Werkstatt',
    gallery: gallery('drava'),
    category: 'sideboard',
    materials: ['walnut', 'oak'],
    finish: 'natural oil',
    period: 'Contemporary',
    year: 2024,
    dimensions: { width_cm: 168, depth_cm: 44, height_cm: 75 },
    price: { amount: 3250, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 3,
    condition: 'new',
    quantity_available: 3,
    description:
      'Walnut-fronted sideboard on an oak carcass, built in Vienna. Three doors, two interior drawers, cable cut-out in the rear panel for media use.',
    images: images('drava-sideboard', 'Drava Sideboard in walnut and oak'),
    specs: {
      construction: 'walnut fronts, solid oak carcass',
      joinery: 'through-dovetailed case',
      back_panel: 'oak, with 80 mm cable cut-out',
      weight_kg: '48',
      care: 'oil every 12-18 months'
    },
    tags: ['storage', 'media', 'dining room']
  },

  // --- Match, but with incomplete published dimensions --------------------
  {
    id: 'marchetti-credenza-1962',
    title: 'Marchetti Credenza, c. 1962',
    maker: 'Unattributed (Italian)',
    gallery: gallery('marchetti'),
    category: 'credenza',
    materials: ['walnut', 'glass'],
    period: 'Mid-century (1960s)',
    year: 1962,
    // The dealer listed depth and height and forgot the width — common on
    // vintage listings. A width-constrained search cannot verify this piece,
    // so it should surface flagged rather than disappear.
    dimensions: { width_cm: null, depth_cm: 45, height_cm: 82, as_published: 'D 45 × H 82 cm' },
    price: { amount: 3200, currency: 'USD', on_request: false },
    availability: 'one_of_a_kind_available',
    condition: 'vintage_excellent',
    quantity_available: 1,
    description:
      'Italian walnut credenza with sliding glass-fronted upper bay, acquired from a private apartment in Monza. Original hardware, light patina consistent with age.',
    images: images('marchetti-credenza-1962', 'Italian walnut credenza c. 1962'),
    specs: {
      construction: 'walnut veneer over solid frame',
      condition_notes: 'two shallow scratches to the top, photographed',
      provenance: 'private collection, Monza',
      care: 'wax polish only'
    },
    tags: ['vintage', 'italian', 'one of a kind']
  },

  // --- Match on everything except a public price --------------------------
  {
    id: 'ferrier-enfilade',
    title: 'Ferrier Enfilade',
    maker: 'Atelier Ferrier',
    gallery: gallery('ferrier'),
    category: 'sideboard',
    materials: ['walnut', 'patinated brass'],
    period: 'Contemporary',
    year: 2025,
    dimensions: { width_cm: 175, depth_cm: 43, height_cm: 74 },
    price: { amount: null, currency: 'EUR', on_request: true },
    availability: 'made_to_order',
    lead_time_weeks: 16,
    condition: 'new',
    description:
      'Commissioned enfilade in French walnut with hand-patinated brass fronts. Each piece is finished to the client brief, so the atelier quotes per commission.',
    images: images('ferrier-enfilade', 'Ferrier Enfilade in walnut and patinated brass'),
    specs: {
      construction: 'solid French walnut',
      joinery: 'hand-cut dovetails',
      lead_time: '16-20 weeks from deposit',
      care: 'brass will continue to patinate'
    },
    tags: ['bespoke', 'storage', 'price on request']
  },

  // --- Near misses, one constraint each -----------------------------------
  {
    id: 'harrow-sideboard',
    title: 'Harrow Sideboard',
    maker: 'Harrow & Vine',
    gallery: gallery('harrow'),
    category: 'sideboard',
    materials: ['walnut'],
    finish: 'hand-rubbed oil',
    period: 'Contemporary',
    year: 2024,
    // 8 cm over the width constraint.
    dimensions: { width_cm: 188, depth_cm: 46, height_cm: 80 },
    price: { amount: 3600, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 2,
    condition: 'new',
    quantity_available: 1,
    description:
      'Generous four-door sideboard in English walnut, built for a dining room wall. Interior shelving is adjustable on 32 mm centres.',
    images: images('harrow-sideboard', 'Harrow Sideboard in English walnut'),
    specs: {
      construction: 'solid English walnut',
      joinery: 'frame and panel, dovetailed drawers',
      weight_kg: '61',
      care: 'oil annually'
    },
    tags: ['storage', 'dining room']
  },
  {
    id: 'oakley-credenza',
    title: 'Oakley Credenza',
    maker: 'Oakley Modern',
    gallery: gallery('oakley'),
    category: 'credenza',
    materials: ['walnut', 'travertine'],
    period: 'Contemporary',
    year: 2025,
    dimensions: { width_cm: 172, depth_cm: 44, height_cm: 73 },
    // $650 over budget.
    price: { amount: 4650, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 2,
    condition: 'new',
    quantity_available: 1,
    description:
      'Walnut credenza with a honed travertine top, made in Brooklyn. Push-latch fronts, no visible hardware.',
    images: images('oakley-credenza', 'Oakley Credenza in walnut with travertine top'),
    specs: {
      construction: 'solid walnut carcass, 20 mm honed travertine top',
      joinery: 'domino, push-latch fronts',
      weight_kg: '74',
      care: 'seal stone every two years'
    },
    tags: ['storage', 'stone top', 'living room']
  },
  {
    id: 'senna-sideboard',
    title: 'Senna Sideboard',
    maker: 'Senna Atelier',
    gallery: gallery('senna'),
    category: 'sideboard',
    materials: ['walnut', 'linen'],
    period: 'Contemporary',
    year: 2023,
    dimensions: { width_cm: 170, depth_cm: 41, height_cm: 71 },
    price: { amount: 3800, currency: 'USD', on_request: false },
    // Right on every spec, but gone.
    availability: 'sold',
    condition: 'new',
    quantity_available: 0,
    description:
      'Walnut sideboard with linen-wrapped sliding fronts. Sold; the atelier takes commissions for a close variant.',
    images: images('senna-sideboard', 'Senna Sideboard in walnut with linen fronts'),
    specs: {
      construction: 'walnut frame, linen-wrapped MDF fronts',
      weight_kg: '38',
      note: 'variant available on commission, 12 weeks'
    },
    tags: ['storage', 'sold']
  },

  // --- Right size and budget, wrong material ------------------------------
  {
    id: 'tiber-credenza',
    title: 'Tiber Credenza',
    maker: 'Tiber Collezioni',
    gallery: gallery('tiber'),
    category: 'credenza',
    materials: ['teak', 'brass'],
    period: 'Mid-century (1950s)',
    year: 1958,
    dimensions: { width_cm: 165, depth_cm: 43, height_cm: 76 },
    price: { amount: 3400, currency: 'USD', on_request: false },
    availability: 'one_of_a_kind_available',
    condition: 'restored',
    quantity_available: 1,
    description:
      'Restored Italian teak credenza, refinished in the Rome workshop. Included as a close alternative when walnut stock is thin.',
    images: images('tiber-credenza', 'Restored Italian teak credenza'),
    specs: {
      construction: 'teak veneer over solid frame',
      condition_notes: 'refinished 2025, new felt drawer liners',
      care: 'teak oil twice yearly'
    },
    tags: ['vintage', 'italian', 'restored']
  },

  // --- A distributor's own inventory --------------------------------------
  {
    id: 'brecon-trade-sideboard-walnut',
    title: 'Brecon Trade Sideboard (Walnut)',
    maker: 'Brecon Trade',
    gallery: gallery('brecon'),
    category: 'sideboard',
    materials: ['walnut'],
    period: 'Contemporary',
    year: 2025,
    dimensions: { width_cm: 160, depth_cm: 40, height_cm: 72 },
    price: { amount: 2950, currency: 'USD', on_request: false },
    availability: 'in_stock',
    lead_time_weeks: 1,
    condition: 'new',
    quantity_available: 11,
    description:
      'Trade-only walnut sideboard held in the Chicago warehouse. Flat-packed, 11 units on hand, volume pricing from four units.',
    images: images('brecon-trade-sideboard-walnut', 'Brecon Trade walnut sideboard'),
    specs: {
      construction: 'walnut veneer over engineered core',
      packaging: 'flat-packed, 2 cartons',
      weight_kg: '41',
      trade_terms: 'volume pricing from 4 units'
    },
    tags: ['trade', 'storage', 'in warehouse'],
    owner_account_id: 'acct_brecon_trade'
  }
];

// --- Filler ---------------------------------------------------------------

interface CategorySpec {
  category: string;
  width: [number, number];
  depth: [number, number];
  height: [number, number];
  price: [number, number];
  materials: readonly string[];
  titles: readonly string[];
  blurb: string;
}

const CATEGORIES: CategorySpec[] = [
  {
    category: 'dining table',
    width: [140, 300],
    depth: [80, 110],
    height: [72, 76],
    price: [1800, 12000],
    materials: ['white oak', 'walnut', 'ash', 'marble', 'travertine', 'steel', 'elm'],
    titles: ['Refectory Table', 'Plank Dining Table', 'Trestle Table', 'Pedestal Dining Table', 'Round Dining Table'],
    blurb: 'Dining table with a solid top and an exposed base, built to seat six to ten.'
  },
  {
    category: 'dining chair',
    width: [42, 58],
    depth: [48, 60],
    height: [76, 88],
    price: [320, 1900],
    materials: ['white oak', 'beech', 'cane', 'leather', 'bouclé', 'ash'],
    titles: ['Spindle Chair', 'Ladderback Chair', 'Curved Dining Chair', 'Cane Side Chair', 'Sled Chair'],
    blurb: 'Dining chair available individually or as a set; upholstery can be specified.'
  },
  {
    category: 'lounge chair',
    width: [62, 95],
    depth: [70, 100],
    height: [62, 85],
    price: [900, 9500],
    materials: ['leather', 'bouclé', 'walnut', 'teak', 'steel', 'shearling'],
    titles: ['Low Lounge Chair', 'Easy Chair', 'Sling Chair', 'Wingback Lounge Chair', 'Swivel Lounge Chair'],
    blurb: 'Lounge chair with a deep seat; frame and upholstery sold as one piece.'
  },
  {
    category: 'coffee table',
    width: [70, 180],
    depth: [50, 100],
    height: [28, 45],
    price: [600, 6500],
    materials: ['travertine', 'marble', 'walnut', 'glass', 'burl', 'brass'],
    titles: ['Plinth Coffee Table', 'Slab Coffee Table', 'Nesting Coffee Tables', 'Oval Coffee Table'],
    blurb: 'Low table for a seating group, in a single material throughout.'
  },
  {
    category: 'floor lamp',
    width: [25, 60],
    depth: [25, 60],
    height: [120, 195],
    price: [400, 4200],
    materials: ['brass', 'patinated brass', 'linen', 'opal glass', 'steel', 'paper'],
    titles: ['Arc Floor Lamp', 'Column Floor Lamp', 'Reading Lamp', 'Uplighter'],
    blurb: 'Floor lamp wired for the destination market; shade sold with the base.'
  },
  {
    category: 'pendant light',
    width: [20, 90],
    depth: [20, 90],
    height: [25, 120],
    price: [350, 5800],
    materials: ['opal glass', 'brass', 'ceramic', 'paper', 'aluminium'],
    titles: ['Globe Pendant', 'Cluster Pendant', 'Cone Pendant', 'Ring Pendant'],
    blurb: 'Pendant supplied with 3 m of flex; drop can be shortened on request.'
  },
  {
    category: 'armchair',
    width: [65, 100],
    depth: [70, 95],
    height: [68, 90],
    price: [800, 7200],
    materials: ['linen', 'leather', 'bouclé', 'oak', 'walnut'],
    titles: ['Club Armchair', 'Barrel Armchair', 'Slipper Chair', 'Tub Chair'],
    blurb: 'Upholstered armchair on a hardwood frame; COM accepted.'
  },
  {
    category: 'bookshelf',
    width: [60, 240],
    depth: [28, 45],
    height: [120, 240],
    price: [700, 8800],
    materials: ['white oak', 'walnut', 'steel', 'ash', 'lacquer'],
    titles: ['Open Bookshelf', 'Ladder Shelf', 'Modular Shelving', 'Wall Unit'],
    blurb: 'Shelving unit with adjustable shelves; wall fixing included.'
  },
  {
    category: 'desk',
    width: [110, 200],
    depth: [55, 85],
    height: [72, 78],
    price: [900, 7600],
    materials: ['walnut', 'white oak', 'leather', 'steel', 'linoleum'],
    titles: ['Writing Desk', 'Pedestal Desk', 'Console Desk', 'Secretary Desk'],
    blurb: 'Desk with a cable channel and one or two shallow drawers.'
  },
  {
    category: 'bench',
    width: [90, 220],
    depth: [30, 50],
    height: [40, 48],
    price: [450, 4800],
    materials: ['white oak', 'walnut', 'leather', 'travertine', 'elm'],
    titles: ['Hall Bench', 'Slatted Bench', 'Window Bench', 'Dining Bench'],
    blurb: 'Bench for an entry or the long side of a dining table.'
  },
  {
    category: 'mirror',
    width: [40, 140],
    depth: [3, 12],
    height: [60, 220],
    price: [300, 5200],
    materials: ['brass', 'walnut', 'oak', 'glass', 'plaster'],
    titles: ['Leaning Mirror', 'Round Wall Mirror', 'Arched Mirror', 'Pier Mirror'],
    blurb: 'Mirror with a hardwood or metal surround; hanging hardware fitted.'
  },
  {
    category: 'rug',
    width: [120, 400],
    depth: [170, 600],
    height: [1, 3],
    price: [600, 14000],
    materials: ['wool', 'jute', 'silk', 'hemp', 'cotton'],
    titles: ['Flatweave Rug', 'Hand-knotted Rug', 'Berber Rug', 'Kilim'],
    blurb: 'Rug sized for a seating group or under a dining table.'
  },
  {
    category: 'console',
    width: [80, 200],
    depth: [25, 45],
    height: [70, 90],
    price: [700, 7400],
    materials: ['walnut', 'travertine', 'brass', 'white oak', 'lacquer'],
    titles: ['Hall Console', 'Demilune Console', 'Narrow Console', 'Plinth Console'],
    blurb: 'Console sized for a hallway or behind a sofa.'
  },
  {
    category: 'cabinet',
    width: [60, 140],
    depth: [35, 55],
    height: [120, 210],
    price: [1100, 11000],
    materials: ['walnut', 'burl', 'lacquer', 'rosewood', 'brass', 'white oak'],
    titles: ['Tall Cabinet', 'Drinks Cabinet', 'Display Cabinet', 'Linen Press'],
    blurb: 'Tall cabinet with interior shelving and, in some configurations, a pull-out tray.'
  },
  {
    category: 'stool',
    width: [30, 50],
    depth: [30, 50],
    height: [45, 78],
    price: [180, 2400],
    materials: ['white oak', 'cane', 'leather', 'ash', 'ceramic'],
    titles: ['Counter Stool', 'Bar Stool', 'Milking Stool', 'Side Stool'],
    blurb: 'Stool at counter or bar height; stackable in some finishes.'
  },
  {
    category: 'sideboard',
    width: [120, 260],
    depth: [38, 50],
    height: [65, 90],
    price: [1400, 9800],
    materials: ['white oak', 'teak', 'rosewood', 'elm', 'lacquer', 'cane', 'ash'],
    titles: ['Four-door Sideboard', 'Sliding-front Sideboard', 'Media Sideboard', 'Low Sideboard'],
    blurb: 'Sideboard with adjustable interior shelving and a cable cut-out.'
  }
];

const PERIODS = [
  'Contemporary',
  'Mid-century (1950s)',
  'Mid-century (1960s)',
  '1970s',
  '1980s',
  'Art Deco',
  'Bauhaus',
  'Scandinavian Modern',
  'Postmodern'
] as const;

const FINISHES = [
  'hand-rubbed oil',
  'matte lacquer',
  'satin wax',
  'natural oil',
  'soap finish',
  'ebonised',
  'bleached',
  'high-gloss lacquer'
] as const;

const AVAILABILITIES: readonly Availability[] = [
  'in_stock',
  'in_stock',
  'made_to_order',
  'made_to_order',
  'one_of_a_kind_available',
  'sold'
];

const CONDITIONS: readonly Condition[] = ['new', 'new', 'new', 'restored', 'vintage_excellent', 'vintage_good'];

const MAKER_FIRST = [
  'Alder', 'Brattle', 'Cordova', 'Dunmore', 'Ellery', 'Fairhaven', 'Glenside', 'Holt',
  'Ingarsby', 'Jarrow', 'Kelvin', 'Lanark', 'Mersey', 'Norbury', 'Orwell', 'Pelham',
  'Quarles', 'Ravel', 'Sefton', 'Thornbury', 'Ulverston', 'Vance', 'Wexford', 'Yarrow'
] as const;

const MAKER_SECOND = ['Studio', 'Werkstatt', 'Atelier', 'Woodshop', 'Form', 'Collective', 'Design', '& Sons', 'Furniture'] as const;

function generatePieces(target: number): Piece[] {
  const out: Piece[] = [];
  const used = new Set(ANCHORS.map(a => a.id));

  let guard = 0;
  while (out.length < target && guard < target * 20) {
    guard++;
    const spec = pick(CATEGORIES);
    const titleBase = pick(spec.titles);
    const makerName = `${pick(MAKER_FIRST)} ${pick(MAKER_SECOND)}`;
    const materials = pickSome(spec.materials, 1, 2);
    const period = pick(PERIODS);
    const g = pick(GALLERIES);

    const id = slug(`${makerName}-${titleBase}-${out.length + 1}`);
    if (used.has(id)) continue;
    used.add(id);

    const width = between(spec.width[0], spec.width[1], 2);
    const depth = between(spec.depth[0], spec.depth[1], 1);
    const height = between(spec.height[0], spec.height[1], 1);

    // About one listing in nine publishes incomplete dimensions, and one in
    // fourteen withholds the price. Both are normal in this market and the
    // search layer has to handle them rather than assume clean data.
    const dimensionGap = rand();
    const dims =
      dimensionGap < 0.07
        ? { width_cm: width, depth_cm: null, height_cm: null, as_published: `W ${width} cm` }
        : dimensionGap < 0.11
          ? { width_cm: null, depth_cm: depth, height_cm: height, as_published: `D ${depth} × H ${height} cm` }
          : { width_cm: width, depth_cm: depth, height_cm: height };

    const onRequest = rand() < 0.07;
    const amount = onRequest ? null : between(spec.price[0], spec.price[1], 10);
    const currency = pick(['USD', 'USD', 'USD', 'EUR', 'GBP'] as const);

    const availability = pick(AVAILABILITIES);
    const condition = period === 'Contemporary' ? 'new' : pick(CONDITIONS);
    const year =
      period === 'Contemporary'
        ? between(2019, 2026)
        : period.includes('1950')
          ? between(1950, 1959)
          : period.includes('1960')
            ? between(1960, 1969)
            : period === '1970s'
              ? between(1970, 1979)
              : period === '1980s'
                ? between(1980, 1989)
                : between(1925, 1995);

    out.push({
      id,
      title: `${titleBase.split(' ')[0]} ${titleBase.split(' ').slice(1).join(' ')}`.trim(),
      maker: makerName,
      gallery: g,
      category: spec.category,
      materials,
      finish: materials.some(m => ['walnut', 'white oak', 'oak', 'teak', 'ash', 'elm', 'rosewood', 'beech'].includes(m))
        ? pick(FINISHES)
        : undefined,
      period,
      year,
      dimensions: dims,
      price: { amount, currency, on_request: onRequest },
      availability,
      lead_time_weeks: availability === 'made_to_order' ? between(4, 20) : availability === 'in_stock' ? between(1, 4) : null,
      condition,
      quantity_available: availability === 'sold' ? 0 : availability === 'in_stock' ? between(1, 6) : 1,
      description: `${spec.blurb} ${materials.join(' and ')} construction, ${period.toLowerCase()}, from ${g.name} in ${g.city}.`,
      images: images(id, `${titleBase} in ${materials.join(' and ')}`),
      specs: {
        construction: `${materials[0]} primary material`,
        ...(dims.width_cm === null ? { dimension_notes: 'width not published by the gallery' } : {}),
        care: 'see gallery listing'
      },
      tags: [spec.category, period.toLowerCase(), ...(availability === 'in_stock' ? ['in stock'] : [])],
      ...(g.id === 'brecon' || g.id === 'nordhavn' ? { owner_account_id: `acct_${g.id}` } : {})
    });
  }

  return out;
}

const pieces = [...ANCHORS, ...generatePieces(238)];

const catalog: Catalog = {
  generated_at: new Date('2026-11-30T00:00:00Z').toISOString(),
  pieces,
  galleries: GALLERIES
};

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../../data/catalog.json');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(catalog, null, 2)}\n`);

const walnutSideboards = pieces.filter(
  p =>
    p.materials.includes('walnut') &&
    (p.category === 'sideboard' || p.category === 'credenza') &&
    p.dimensions.width_cm !== null &&
    p.dimensions.width_cm <= 180 &&
    (p.price.amount ?? Infinity) <= 4000
);

console.log(`wrote ${pieces.length} pieces to ${outPath}`);
console.log(`demo query sanity check: ${walnutSideboards.length} walnut sideboards/credenzas <= 180 cm and <= $4,000`);
for (const p of walnutSideboards) {
  console.log(`  - ${p.title} (${p.dimensions.width_cm} cm, $${p.price.amount}, ${p.availability})`);
}
