/**
 * Shapes for the mock catalog.
 *
 * These are deliberately closer to what 500+ independent galleries actually
 * publish than to a clean internal data model: dimensions go missing, prices
 * are sometimes on request, and "available" means different things for a
 * one-off vintage piece and a made-to-order one. The search layer has to cope
 * with that rather than pretend it away.
 */

export type Availability =
  | 'in_stock'
  | 'made_to_order'
  | 'one_of_a_kind_available'
  | 'sold';

export type Condition = 'new' | 'restored' | 'vintage_excellent' | 'vintage_good';

/**
 * Width/depth/height in centimetres, as published. Any of them may be missing:
 * a gallery that lists "W 180" and nothing else is common, and dropping those
 * listings from results silently is worse than surfacing them with a flag.
 */
export interface Dimensions {
  width_cm: number | null;
  depth_cm: number | null;
  height_cm: number | null;
  seat_height_cm?: number | null;
  /** Verbatim dimension string from the gallery, when it was ambiguous. */
  as_published?: string;
}

export interface Price {
  amount: number | null;
  currency: 'USD' | 'EUR' | 'GBP';
  /** True when the gallery lists the piece without a public price. */
  on_request: boolean;
}

export interface Image {
  url: string;
  width: number;
  height: number;
  role: 'hero' | 'detail' | 'in_situ';
  alt: string;
}

export interface Gallery {
  id: string;
  name: string;
  city: string;
  country: string;
  url: string;
}

export interface Piece {
  id: string;
  title: string;
  maker: string;
  /** Gallery, studio or dealer the listing came from. */
  gallery: Gallery;
  category: string;
  materials: string[];
  finish?: string;
  period: string;
  year?: number | null;
  dimensions: Dimensions;
  price: Price;
  availability: Availability;
  lead_time_weeks?: number | null;
  condition: Condition;
  quantity_available?: number;
  description: string;
  images: Image[];
  specs: Record<string, string>;
  tags: string[];
  /** Set on listings owned by a distributor or salesperson account. */
  owner_account_id?: string;
}

export interface Catalog {
  generated_at: string;
  pieces: Piece[];
  galleries: Gallery[];
}
