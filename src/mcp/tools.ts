import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { config } from '../config.js';
import { search, type SearchArgs } from '../catalog/search.js';
import { catalogMeta, facets, pieceById } from '../catalog/store.js';
import type { Piece } from '../catalog/types.js';
import {
  addItems,
  createProject,
  getProject,
  listProjects,
  removeItem,
  seedDemoProject,
  type Project
} from '../projects/store.js';
import {
  availabilityDisplay,
  dimensionDisplay,
  errorResult,
  priceDisplay,
  renderSearch,
  searchStructured,
  toolResult
} from './format.js';

/**
 * Tool surface.
 *
 * Shaped around what a designer is doing -- narrow a shortlist, check one
 * piece properly, put it in a client project, price the room -- rather than
 * around catalog endpoints. The practical test: an assistant that has only
 * read these descriptions should pick the right tool for
 * "find me a walnut sideboard under 180 cm wide for under $4,000" on the first
 * try, and should know not to call search_pieces again just to get an image.
 */

/** outputSchema is only declared when structured content is actually sent. */
const withStructured = config.responseMode !== 'text';

function declare<T extends Record<string, unknown>>(schema: T): T | undefined {
  return withStructured ? schema : undefined;
}

const AVAILABILITY = z.enum(['in_stock', 'made_to_order', 'one_of_a_kind_available', 'sold']);

const searchInput = {
  query: z
    .string()
    .optional()
    .describe(
      'Free text, for anything the structured filters below cannot express — a style ("brutalist"), a maker you are not sure of the spelling of, a motif ("fluted"). Leave it out when the filters already say everything; an unnecessary query word narrows results more than you expect.'
    ),
  category: z
    .array(z.string())
    .optional()
    .describe(
      'Piece types, e.g. ["sideboard"], ["dining chair"]. Related categories are searched automatically — a sideboard search includes credenzas — and the response reports what was included. Call catalog_facets for the exact list.'
    ),
  materials: z
    .array(z.string())
    .optional()
    .describe(
      'Materials, matched as any-of: ["walnut"] returns pieces where walnut is primary or secondary, and the result says which. Use the material a client would name ("walnut", "travertine", "bouclé"), not a finish.'
    ),
  maker: z.string().optional().describe('Maker, studio or designer name. Substring match, so "Halvard" finds "Studio Halvard".'),
  period: z
    .array(z.string())
    .optional()
    .describe('Periods, e.g. ["Mid-century (1960s)", "Contemporary"]. Exact values only — call catalog_facets first.'),
  location: z
    .string()
    .optional()
    .describe('City or two-letter country code of the gallery holding the piece, e.g. "Copenhagen" or "IT". Useful when shipping or a site visit matters.'),
  min_width_cm: z.number().positive().optional().describe('Minimum width in centimetres.'),
  max_width_cm: z
    .number()
    .positive()
    .optional()
    .describe(
      'Maximum width in centimetres — the constraint a wall or alcove imposes. Centimetres always; convert inches before calling. Listings where the gallery never published a width are still returned, flagged dimension_confidence: "partial", rather than dropped.'
    ),
  min_depth_cm: z.number().positive().optional().describe('Minimum depth in centimetres.'),
  max_depth_cm: z.number().positive().optional().describe('Maximum depth in centimetres — walkway and door-swing constraints.'),
  min_height_cm: z.number().positive().optional().describe('Minimum height in centimetres.'),
  max_height_cm: z.number().positive().optional().describe('Maximum height in centimetres — window sills, wainscoting, a sloped ceiling.'),
  price_min: z.number().nonnegative().optional().describe('Minimum price in USD.'),
  price_max: z
    .number()
    .positive()
    .optional()
    .describe(
      'Maximum price in USD. Non-USD listings are converted before comparison and the result says so. Price-on-request listings are kept and flagged, because "no public price" is not "over budget" — pass include_price_on_request: false to drop them.'
    ),
  availability: z
    .array(AVAILABILITY)
    .optional()
    .describe(
      'Defaults to everything a client could actually buy: in_stock, made_to_order, one_of_a_kind_available. Sold pieces are excluded unless you ask for them, which is worth doing when a client likes a discontinued piece and the gallery might commission a variant.'
    ),
  include_partial_dimensions: z
    .boolean()
    .optional()
    .describe('Default true. Set false only when a dimension is hard — a built-in alcove — and a maybe is useless.'),
  include_price_on_request: z.boolean().optional().describe('Default true. Set false when the client has a firm ceiling and will not wait for a quote.'),
  owner_account_id: z
    .string()
    .optional()
    .describe('Restricts results to one account\'s own listed inventory. For salespeople and distributors searching their own stock.'),
  sort: z
    .enum(['relevance', 'price_asc', 'price_desc', 'width_asc', 'width_desc'])
    .optional()
    .describe('Default relevance, which weighs material match, how well the piece uses the available width, budget fit and availability.'),
  limit: z.number().int().positive().optional().describe(`Results per page, default 8, capped at ${config.maxPageSize} to protect context.`),
  cursor: z.string().optional().describe('Pass next_cursor from a previous response for the next page. Do not construct this yourself.')
};

const searchOutput = {
  total_matches: z.number(),
  returned: z.number(),
  next_cursor: z.string().nullable(),
  applied_filters: z.record(z.string(), z.unknown()),
  expanded_categories: z.array(z.string()),
  excluded_by_default: z.array(z.string()),
  results: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      maker: z.string(),
      gallery: z.string(),
      location: z.string(),
      category: z.string(),
      materials: z.array(z.string()),
      period: z.string(),
      width_cm: z.number().nullable(),
      depth_cm: z.number().nullable(),
      height_cm: z.number().nullable(),
      dimension_confidence: z.enum(['exact', 'partial']),
      price_amount: z.number().nullable(),
      price_currency: z.string(),
      price_on_request: z.boolean(),
      availability: z.string(),
      lead_time_weeks: z.number().nullable(),
      is_own_inventory: z.boolean(),
      why_it_fits: z.string(),
      caveats: z.array(z.string())
    })
  ),
  relaxations: z.array(
    z.object({
      label: z.string(),
      suggested_args: z.record(z.string(), z.unknown()),
      additional_matches: z.number()
    })
  )
};

function userIdFrom(extra: { authInfo?: { extra?: Record<string, unknown> } }): string {
  const fromToken = extra.authInfo?.extra?.['user_id'];
  return typeof fromToken === 'string' ? fromToken : 'demo-user';
}

function pieceSummary(piece: Piece): string {
  return `${piece.title} — ${piece.maker} · ${piece.materials.join(', ')} · ${dimensionDisplay(piece)} · ${priceDisplay(piece)} · ${availabilityDisplay(piece)}`;
}

function renderProject(project: Project): string {
  const lines = [`${project.name}${project.client ? ` (client: ${project.client})` : ''} — ${project.id}`];
  if (project.notes) lines.push(`  ${project.notes}`);
  if (project.items.length === 0) {
    lines.push('  (empty)');
    return lines.join('\n');
  }
  for (const item of project.items) {
    const piece = pieceById(item.piece_id);
    const label = piece ? pieceSummary(piece) : `${item.piece_id} (no longer in the catalog)`;
    lines.push(`  · ${item.room ? `[${item.room}] ` : ''}${item.quantity > 1 ? `${item.quantity}× ` : ''}${label}`);
    if (item.note) lines.push(`      note: ${item.note}`);
  }
  return lines.join('\n');
}

function projectStructured(project: Project): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    client: project.client,
    notes: project.notes,
    updated_at: project.updated_at,
    items: project.items.map(item => {
      const piece = pieceById(item.piece_id);
      return {
        piece_id: item.piece_id,
        title: piece?.title ?? null,
        maker: piece?.maker ?? null,
        room: item.room,
        quantity: item.quantity,
        note: item.note,
        price_amount: piece?.price.amount ?? null,
        price_currency: piece?.price.currency ?? null,
        price_on_request: piece?.price.on_request ?? null,
        availability: piece?.availability ?? null
      };
    })
  };
}

export function registerTools(server: McpServer): void {
  const meta = catalogMeta();

  // --- Discovery ----------------------------------------------------------

  server.registerTool(
    'search_pieces',
    {
      title: 'Search furniture and design pieces',
      description: [
        'Search the catalog by dimensions, material, maker, period, location, price and stock status.',
        '',
        'This is the tool for turning a client brief into a shortlist. Put every constraint from the brief into the structured filters rather than into `query` — "walnut sideboard under 180 cm wide for under $4,000" is materials: ["walnut"], category: ["sideboard"], max_width_cm: 180, price_max: 4000, and no query at all.',
        '',
        'Returns one line per piece: id, maker, materials, dimensions, price, availability and why it fits — enough to shortlist from, and no more. Full specs, provenance and high-resolution image URLs live in get_piece; do not call this tool again to get them.',
        '',
        'When few pieces match, the response also reports what one loosened constraint would buy you ("widen to 195 cm → 6 more"), so you can offer a real alternative instead of reporting a dead end.'
      ].join('\n'),
      inputSchema: searchInput,
      outputSchema: declare(searchOutput),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async args => {
      const result = search(args as SearchArgs, config.maxPageSize);
      return toolResult(renderSearch(result, args.query), searchStructured(result));
    }
  );

  server.registerTool(
    'get_piece',
    {
      title: 'Get one piece in full',
      description: [
        'Full record for one piece: construction and joinery, finish, condition and provenance, lead time, gallery contact, and image URLs at the resolution needed for a mood board or a render.',
        '',
        'Call this for the one to three pieces a client is actually deciding between, after search_pieces has narrowed things down. Calling it across a whole page of search results wastes context that the conversation needs.',
        '',
        'verbosity: "compact" is a few lines; "standard" adds specs and the hero image; "full" adds every image, provenance and care notes. Use "full" only when building a mood board or a spec sheet.'
      ].join('\n'),
      inputSchema: {
        piece_id: z.string().describe('The piece id from search_pieces, e.g. "fenwick-sideboard".'),
        verbosity: z.enum(['compact', 'standard', 'full']).optional().describe('Default "standard".')
      },
      outputSchema: declare({
        id: z.string(),
        title: z.string(),
        maker: z.string(),
        gallery: z.object({ name: z.string(), city: z.string(), country: z.string(), url: z.string() }),
        category: z.string(),
        materials: z.array(z.string()),
        finish: z.string().nullable(),
        period: z.string(),
        year: z.number().nullable(),
        width_cm: z.number().nullable(),
        depth_cm: z.number().nullable(),
        height_cm: z.number().nullable(),
        dimensions_as_published: z.string().nullable(),
        price_amount: z.number().nullable(),
        price_currency: z.string(),
        price_on_request: z.boolean(),
        availability: z.string(),
        lead_time_weeks: z.number().nullable(),
        condition: z.string(),
        quantity_available: z.number().nullable(),
        description: z.string(),
        specs: z.record(z.string(), z.string()),
        images: z.array(z.object({ url: z.string(), width: z.number(), height: z.number(), role: z.string(), alt: z.string() })),
        tags: z.array(z.string())
      }),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ piece_id, verbosity }) => {
      const piece = pieceById(piece_id);
      if (!piece) {
        return errorResult(
          `No piece with id "${piece_id}".`,
          'Ids come from search_pieces and look like "fenwick-sideboard". If this came from a saved project, the listing may have been withdrawn by the gallery.'
        );
      }

      const level = verbosity ?? 'standard';
      const lines = [
        pieceSummary(piece),
        `${piece.id} · ${piece.category} · ${piece.period}${piece.year ? ` (${piece.year})` : ''} · ${piece.condition.replace(/_/g, ' ')}`,
        `${piece.gallery.name}, ${piece.gallery.city}, ${piece.gallery.country} — ${piece.gallery.url}`
      ];

      if (level !== 'compact') {
        lines.push('', piece.description);
        const specEntries = Object.entries(piece.specs);
        if (specEntries.length > 0) {
          lines.push('', 'Specs:');
          for (const [key, value] of specEntries) lines.push(`  ${key.replace(/_/g, ' ')}: ${value}`);
        }
        const hero = piece.images.find(i => i.role === 'hero');
        if (hero) lines.push('', `Hero image: ${hero.url} (${hero.width}×${hero.height})`);
      }

      if (level === 'full') {
        lines.push('', 'All images:');
        for (const image of piece.images) lines.push(`  ${image.role}: ${image.url} (${image.width}×${image.height}) — ${image.alt}`);
        if (piece.tags.length > 0) lines.push('', `Tags: ${piece.tags.join(', ')}`);
      }

      return toolResult(lines.join('\n'), {
        id: piece.id,
        title: piece.title,
        maker: piece.maker,
        gallery: { name: piece.gallery.name, city: piece.gallery.city, country: piece.gallery.country, url: piece.gallery.url },
        category: piece.category,
        materials: piece.materials,
        finish: piece.finish ?? null,
        period: piece.period,
        year: piece.year ?? null,
        width_cm: piece.dimensions.width_cm,
        depth_cm: piece.dimensions.depth_cm,
        height_cm: piece.dimensions.height_cm,
        dimensions_as_published: piece.dimensions.as_published ?? null,
        price_amount: piece.price.amount,
        price_currency: piece.price.currency,
        price_on_request: piece.price.on_request,
        availability: piece.availability,
        lead_time_weeks: piece.lead_time_weeks ?? null,
        condition: piece.condition,
        quantity_available: piece.quantity_available ?? null,
        description: piece.description,
        specs: piece.specs,
        images: level === 'compact' ? [] : piece.images,
        tags: piece.tags
      });
    }
  );

  server.registerTool(
    'compare_pieces',
    {
      title: 'Compare pieces side by side',
      description: [
        'Two to five pieces lined up on the attributes a designer decides on: dimensions, materials, price, lead time, availability, condition and gallery location.',
        '',
        'Use this when a client is choosing between shortlisted pieces, instead of calling get_piece several times and comparing by hand — the alignment is the point, and it costs a fraction of the context.'
      ].join('\n'),
      inputSchema: {
        piece_ids: z.array(z.string()).min(2).max(5).describe('Two to five piece ids from search_pieces.')
      },
      outputSchema: declare({
        pieces: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            maker: z.string(),
            materials: z.array(z.string()),
            width_cm: z.number().nullable(),
            depth_cm: z.number().nullable(),
            height_cm: z.number().nullable(),
            price_amount: z.number().nullable(),
            price_currency: z.string(),
            price_on_request: z.boolean(),
            availability: z.string(),
            lead_time_weeks: z.number().nullable(),
            condition: z.string(),
            location: z.string()
          })
        ),
        not_found: z.array(z.string())
      }),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ piece_ids }) => {
      const found: Piece[] = [];
      const missing: string[] = [];
      for (const id of piece_ids) {
        const piece = pieceById(id);
        if (piece) found.push(piece);
        else missing.push(id);
      }

      if (found.length < 2) {
        return errorResult(
          `Need at least two known pieces to compare; could not find ${missing.map(m => `"${m}"`).join(', ')}.`,
          'Run search_pieces first and use the ids it returns.'
        );
      }

      const rows: Array<[string, (p: Piece) => string]> = [
        ['maker', p => p.maker],
        ['materials', p => p.materials.join(', ')],
        ['dimensions', p => dimensionDisplay(p)],
        ['price', p => priceDisplay(p)],
        ['availability', p => availabilityDisplay(p)],
        ['condition', p => p.condition.replace(/_/g, ' ')],
        ['period', p => p.period],
        ['gallery', p => `${p.gallery.name}, ${p.gallery.city}`]
      ];

      const lines: string[] = [];
      if (missing.length > 0) lines.push(`Not found, skipped: ${missing.join(', ')}`, '');
      found.forEach((p, i) => lines.push(`${String.fromCharCode(65 + i)}. ${p.title} (${p.id})`));
      lines.push('');
      for (const [label, render] of rows) {
        lines.push(`${label}:`);
        found.forEach((p, i) => lines.push(`  ${String.fromCharCode(65 + i)}: ${render(p)}`));
      }

      return toolResult(lines.join('\n'), {
        pieces: found.map(p => ({
          id: p.id,
          title: p.title,
          maker: p.maker,
          materials: p.materials,
          width_cm: p.dimensions.width_cm,
          depth_cm: p.dimensions.depth_cm,
          height_cm: p.dimensions.height_cm,
          price_amount: p.price.amount,
          price_currency: p.price.currency,
          price_on_request: p.price.on_request,
          availability: p.availability,
          lead_time_weeks: p.lead_time_weeks ?? null,
          condition: p.condition,
          location: `${p.gallery.city}, ${p.gallery.country}`
        })),
        not_found: missing
      });
    }
  );

  server.registerTool(
    'catalog_facets',
    {
      title: 'List the catalog\'s filter values',
      description: [
        `The exact values that exist in the catalog: categories, materials, periods, makers and gallery locations. ${meta.pieces} pieces from ${meta.galleries} galleries.`,
        '',
        'Call this once before a search that needs an exact value — category and period are matched exactly, so guessing "60s" instead of "Mid-century (1960s)" returns nothing. Materials and makers are matched loosely and rarely need it.'
      ].join('\n'),
      inputSchema: {
        facet: z
          .enum(['categories', 'materials', 'periods', 'makers', 'locations', 'all'])
          .optional()
          .describe('Default "all". Narrow it when you only need one list — "makers" alone is long.')
      },
      outputSchema: declare({
        categories: z.array(z.string()).optional(),
        materials: z.array(z.string()).optional(),
        periods: z.array(z.string()).optional(),
        makers: z.array(z.string()).optional(),
        locations: z.array(z.string()).optional(),
        catalog: z.object({ pieces: z.number(), galleries: z.number(), generated_at: z.string() })
      }),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ facet }) => {
      const all = facets();
      const which = facet ?? 'all';
      const selected =
        which === 'all'
          ? all
          : ({ [which]: all[which as keyof typeof all] } as Partial<typeof all>);

      const lines: string[] = [];
      for (const [key, values] of Object.entries(selected)) {
        if (!values) continue;
        const list = values as string[];
        // Makers are long; the list is useful as a count plus a sample.
        if (key === 'makers' && which === 'all') {
          lines.push(`makers (${list.length}): ${list.slice(0, 12).join(', ')}, …`);
        } else {
          lines.push(`${key} (${list.length}): ${list.join(', ')}`);
        }
      }
      lines.push('', `Catalog: ${meta.pieces} pieces, ${meta.galleries} galleries.`);

      return toolResult(lines.join('\n'), { ...selected, catalog: meta });
    }
  );

  // --- Projects -----------------------------------------------------------

  server.registerTool(
    'list_projects',
    {
      title: 'List the signed-in user\'s projects',
      description: [
        'The projects in the signed-in user\'s own Scour account, each with the pieces saved to it and which room they are assigned to.',
        '',
        'Call this before saving anything, so pieces go into the project the user means rather than a new one with a similar name.'
      ].join('\n'),
      inputSchema: {},
      outputSchema: declare({
        projects: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            client: z.string().nullable(),
            notes: z.string().nullable(),
            updated_at: z.string(),
            items: z.array(z.record(z.string(), z.unknown()))
          })
        )
      }),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async (_args, extra) => {
      const userId = userIdFrom(extra);
      seedDemoProject(userId);
      const projects = listProjects(userId);
      const text =
        projects.length === 0
          ? 'No projects yet. create_project starts one.'
          : projects.map(renderProject).join('\n\n');
      return toolResult(text, { projects: projects.map(projectStructured) });
    }
  );

  server.registerTool(
    'create_project',
    {
      title: 'Create a project',
      description:
        'Starts a new project in the signed-in user\'s account — a bundle for one client, room or wishlist. Check list_projects first; designers usually want pieces added to an existing project rather than a second one for the same client.',
      inputSchema: {
        name: z.string().min(1).describe('What the designer calls it, e.g. "Calloway Residence" or "Hotel Verde — lobby".'),
        client: z.string().optional().describe('Client or account name, when the project is for one.'),
        notes: z.string().optional().describe('Brief in a sentence or two: style direction, constraints, things the client has ruled out.')
      },
      outputSchema: declare({ id: z.string(), name: z.string(), client: z.string().nullable(), notes: z.string().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ name, client, notes }, extra) => {
      const userId = userIdFrom(extra);
      const project = createProject(userId, { name, ...(client ? { client } : {}), ...(notes ? { notes } : {}) });
      return toolResult(`Created "${project.name}" (${project.id}).`, {
        id: project.id,
        name: project.name,
        client: project.client,
        notes: project.notes
      });
    }
  );

  server.registerTool(
    'add_pieces_to_project',
    {
      title: 'Save pieces to a project',
      description: [
        'Adds one or more pieces to a project, optionally assigned to a room and with a note on why.',
        '',
        'Takes several pieces in one call — save a whole shortlist at once rather than one call per piece. Pass replace_piece_id to swap: the new piece goes in and that one comes out, which is what a client means by "use the other one instead".',
        '',
        'Adding a piece already in that room increases its quantity instead of duplicating the row.'
      ].join('\n'),
      inputSchema: {
        project_id: z.string().describe('Project id from list_projects. The project name works too, if it is unambiguous.'),
        pieces: z
          .array(
            z.object({
              piece_id: z.string().describe('Piece id from search_pieces.'),
              room: z.string().optional().describe('Room or zone, e.g. "dining room". Lets project_cost_summary break costs down by room.'),
              quantity: z.number().int().positive().optional().describe('Default 1. Use it for sets — six dining chairs.'),
              note: z.string().optional().describe('Why this piece, for the designer reading the project later.')
            })
          )
          .min(1)
          .max(25)
          .describe('The pieces to add.'),
        replace_piece_id: z.string().optional().describe('A piece to remove as part of the same change — a swap rather than an add.')
      },
      outputSchema: declare({
        project_id: z.string(),
        added: z.array(z.string()),
        quantity_increased: z.array(z.string()),
        replaced: z.string().nullable(),
        unknown_pieces: z.array(z.string()),
        item_count: z.number()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ project_id, pieces, replace_piece_id }, extra) => {
      const userId = userIdFrom(extra);
      seedDemoProject(userId);

      if (!getProject(userId, project_id)) {
        const names = listProjects(userId).map(p => `${p.name} (${p.id})`);
        return errorResult(
          `No project matching "${project_id}".`,
          names.length > 0 ? `Projects in this account: ${names.join(', ')}.` : 'This account has no projects yet — create_project starts one.'
        );
      }

      const unknown = pieces.map(p => p.piece_id).filter(id => !pieceById(id));
      const valid = pieces.filter(p => pieceById(p.piece_id));

      if (valid.length === 0) {
        return errorResult(
          `None of those piece ids are in the catalog: ${unknown.join(', ')}.`,
          'Ids come from search_pieces, e.g. "fenwick-sideboard".'
        );
      }

      let replaced: string | null = null;
      if (replace_piece_id) {
        const { removed } = removeItem(userId, project_id, replace_piece_id);
        replaced = removed ? replace_piece_id : null;
      }

      const { project, added, already_present } = addItems(
        userId,
        project_id,
        valid.map(p => ({
          piece_id: p.piece_id,
          ...(p.room ? { room: p.room } : {}),
          ...(p.quantity ? { quantity: p.quantity } : {}),
          ...(p.note ? { note: p.note } : {})
        }))
      );

      const lines: string[] = [];
      if (added.length > 0) {
        lines.push(`Added to ${project.name}: ${added.map(id => pieceById(id)?.title ?? id).join(', ')}.`);
      }
      if (already_present.length > 0) {
        lines.push(`Already in the project, quantity increased: ${already_present.map(id => pieceById(id)?.title ?? id).join(', ')}.`);
      }
      if (replace_piece_id) {
        lines.push(replaced ? `Removed ${pieceById(replaced)?.title ?? replaced}.` : `Nothing to replace — ${replace_piece_id} was not in this project.`);
      }
      if (unknown.length > 0) lines.push(`Skipped, not in the catalog: ${unknown.join(', ')}.`);
      lines.push(`${project.name} now holds ${project.items.length} piece${project.items.length === 1 ? '' : 's'}.`);

      return toolResult(lines.join('\n'), {
        project_id: project.id,
        added,
        quantity_increased: already_present,
        replaced,
        unknown_pieces: unknown,
        item_count: project.items.length
      });
    }
  );

  server.registerTool(
    'remove_piece_from_project',
    {
      title: 'Remove a piece from a project',
      description:
        'Takes a piece out of a project. Scoped to one room when the same piece is used in several. Removes the project row, never the listing itself.',
      inputSchema: {
        project_id: z.string().describe('Project id or unambiguous name.'),
        piece_id: z.string().describe('Piece id to remove.'),
        room: z.string().optional().describe('Only remove it from this room. Leave out to remove it everywhere in the project.')
      },
      outputSchema: declare({ project_id: z.string(), removed: z.boolean(), item_count: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ project_id, piece_id, room }, extra) => {
      const userId = userIdFrom(extra);
      seedDemoProject(userId);

      if (!getProject(userId, project_id)) {
        return errorResult(`No project matching "${project_id}".`, 'Call list_projects for the ids in this account.');
      }

      const { project, removed } = removeItem(userId, project_id, piece_id, room);
      const label = pieceById(piece_id)?.title ?? piece_id;
      return toolResult(
        removed
          ? `Removed ${label} from ${project.name}${room ? ` (${room})` : ''}. ${project.items.length} piece${project.items.length === 1 ? '' : 's'} left.`
          : `${label} was not in ${project.name}${room ? ` under "${room}"` : ''}; nothing changed.`,
        { project_id: project.id, removed, item_count: project.items.length }
      );
    }
  );

  server.registerTool(
    'project_cost_summary',
    {
      title: 'Cost summary for a project',
      description: [
        'Totals a project, broken down by room, category or maker, with lead times and anything that cannot be priced yet.',
        '',
        'Price-on-request pieces are counted and listed separately rather than treated as zero — a total that quietly omits them is worse than no total. Non-USD listings are converted and the rate noted.'
      ].join('\n'),
      inputSchema: {
        project_id: z.string().describe('Project id or unambiguous name.'),
        group_by: z.enum(['room', 'category', 'maker', 'none']).optional().describe('Default "room".')
      },
      outputSchema: declare({
        project_id: z.string(),
        project_name: z.string(),
        currency: z.string(),
        total_priced: z.number(),
        piece_count: z.number(),
        unpriced_pieces: z.array(z.object({ piece_id: z.string(), title: z.string(), reason: z.string() })),
        longest_lead_time_weeks: z.number().nullable(),
        groups: z.array(z.object({ group: z.string(), subtotal: z.number(), piece_count: z.number() }))
      }),
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ project_id, group_by }, extra) => {
      const userId = userIdFrom(extra);
      seedDemoProject(userId);

      const project = getProject(userId, project_id);
      if (!project) {
        return errorResult(`No project matching "${project_id}".`, 'Call list_projects for the ids in this account.');
      }

      const fx: Record<string, number> = { USD: 1, EUR: 1.09, GBP: 1.27 };
      const grouping = group_by ?? 'room';
      const groups = new Map<string, { subtotal: number; piece_count: number }>();
      const unpriced: Array<{ piece_id: string; title: string; reason: string }> = [];
      let total = 0;
      let pieceCount = 0;
      let longestLead: number | null = null;
      let convertedAny = false;

      for (const item of project.items) {
        const piece = pieceById(item.piece_id);
        if (!piece) {
          unpriced.push({ piece_id: item.piece_id, title: item.piece_id, reason: 'listing withdrawn from the catalog' });
          continue;
        }

        pieceCount += item.quantity;
        if (piece.lead_time_weeks && (longestLead === null || piece.lead_time_weeks > longestLead)) {
          longestLead = piece.lead_time_weeks;
        }

        const key =
          grouping === 'room'
            ? item.room ?? 'unassigned'
            : grouping === 'category'
              ? piece.category
              : grouping === 'maker'
                ? piece.maker
                : 'all';

        const bucket = groups.get(key) ?? { subtotal: 0, piece_count: 0 };
        bucket.piece_count += item.quantity;

        if (piece.price.on_request || piece.price.amount === null) {
          unpriced.push({ piece_id: piece.id, title: piece.title, reason: 'price on request' });
        } else {
          const rate = fx[piece.price.currency] ?? 1;
          if (piece.price.currency !== 'USD') convertedAny = true;
          const line = Math.round(piece.price.amount * rate) * item.quantity;
          bucket.subtotal += line;
          total += line;
        }

        groups.set(key, bucket);
      }

      const lines = [`${project.name} — ${pieceCount} piece${pieceCount === 1 ? '' : 's'}, $${total.toLocaleString('en-US')} priced`];
      if (grouping !== 'none') {
        lines.push('');
        for (const [key, bucket] of [...groups.entries()].sort((a, b) => b[1].subtotal - a[1].subtotal)) {
          lines.push(`  ${key}: $${bucket.subtotal.toLocaleString('en-US')} (${bucket.piece_count})`);
        }
      }
      if (unpriced.length > 0) {
        lines.push('', `Not in the total (${unpriced.length}):`);
        for (const u of unpriced) lines.push(`  ${u.title} — ${u.reason}`);
      }
      if (longestLead !== null) lines.push('', `Longest lead time: ${longestLead} weeks.`);
      if (convertedAny) lines.push('Non-USD listings converted at today\'s rate.');

      return toolResult(lines.join('\n'), {
        project_id: project.id,
        project_name: project.name,
        currency: 'USD',
        total_priced: total,
        piece_count: pieceCount,
        unpriced_pieces: unpriced,
        longest_lead_time_weeks: longestLead,
        groups: [...groups.entries()].map(([group, bucket]) => ({ group, subtotal: bucket.subtotal, piece_count: bucket.piece_count }))
      });
    }
  );
}

/**
 * One prompt, for the workflow the whole server exists to serve: brief in,
 * shortlist out. Prompts are cheap and they document the intended tool order
 * for anyone evaluating the server.
 */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'client_brief',
    {
      title: 'Turn a client brief into a shortlist',
      description: 'Takes a brief in the designer\'s own words and works it into a saved, costed shortlist.',
      argsSchema: {
        brief: z.string().describe('The brief: style, room, dimensions, budget, anything the client has ruled out.'),
        project_name: z.string().optional().describe('Project to save into. Leave out to be asked.')
      }
    },
    ({ brief, project_name }) => ({
      messages: [
        {
          role: 'user' as const,
          content: {
            type: 'text' as const,
            text: [
              `Client brief: ${brief}`,
              project_name ? `Save the shortlist to the project "${project_name}".` : '',
              '',
              'Work it like this:',
              '1. Pull every hard constraint out of the brief — dimensions, budget, material, period — and name anything the brief leaves open.',
              '2. Search with the hard constraints as structured filters. If fewer than three pieces come back, use the relaxations in the response to say what loosening one constraint would buy, and ask which one gives.',
              '3. Shortlist three to five, and say in one line each why it fits and what the compromise is.',
              '4. Save the shortlist to the project with rooms assigned, then give a cost summary with lead times.',
              '',
              'Flag anything with partial dimensions or a price on request rather than quietly leaving it in the total.'
            ]
              .filter(Boolean)
              .join('\n')
          }
        }
      ]
    })
  );
}
