import { randomUUID } from 'node:crypto';

/**
 * Projects are per-user, which is the whole reason this server needs OAuth:
 * the assistant saves into the designer's own account, not a shared bucket.
 *
 * In-memory for the mock. The interface is deliberately the one a Postgres or
 * platform-API implementation would expose, so swapping it is a single file.
 */

export interface ProjectItem {
  piece_id: string;
  room: string | null;
  quantity: number;
  note: string | null;
  added_at: string;
}

export interface Project {
  id: string;
  name: string;
  client: string | null;
  notes: string | null;
  items: ProjectItem[];
  created_at: string;
  updated_at: string;
}

const projectsByUser = new Map<string, Project[]>();

function now(): string {
  return new Date().toISOString();
}

function listFor(userId: string): Project[] {
  let list = projectsByUser.get(userId);
  if (!list) {
    list = [];
    projectsByUser.set(userId, list);
  }
  return list;
}

export function listProjects(userId: string): Project[] {
  return listFor(userId);
}

export function getProject(userId: string, projectId: string): Project | undefined {
  return listFor(userId).find(p => p.id === projectId || p.name.toLowerCase() === projectId.toLowerCase());
}

export function createProject(userId: string, input: { name: string; client?: string; notes?: string }): Project {
  const project: Project = {
    id: `prj_${randomUUID().slice(0, 8)}`,
    name: input.name,
    client: input.client ?? null,
    notes: input.notes ?? null,
    items: [],
    created_at: now(),
    updated_at: now()
  };
  listFor(userId).push(project);
  return project;
}

export function addItems(
  userId: string,
  projectId: string,
  items: Array<{ piece_id: string; room?: string; quantity?: number; note?: string }>
): { project: Project; added: string[]; already_present: string[] } {
  const project = getProject(userId, projectId);
  if (!project) throw new Error(`no project found for "${projectId}"`);

  const added: string[] = [];
  const already: string[] = [];

  for (const item of items) {
    const existing = project.items.find(i => i.piece_id === item.piece_id && i.room === (item.room ?? null));
    if (existing) {
      existing.quantity += item.quantity ?? 1;
      already.push(item.piece_id);
      continue;
    }
    project.items.push({
      piece_id: item.piece_id,
      room: item.room ?? null,
      quantity: item.quantity ?? 1,
      note: item.note ?? null,
      added_at: now()
    });
    added.push(item.piece_id);
  }

  project.updated_at = now();
  return { project, added, already_present: already };
}

export function removeItem(
  userId: string,
  projectId: string,
  pieceId: string,
  room?: string
): { project: Project; removed: boolean } {
  const project = getProject(userId, projectId);
  if (!project) throw new Error(`no project found for "${projectId}"`);

  const before = project.items.length;
  project.items = project.items.filter(i => {
    if (i.piece_id !== pieceId) return true;
    if (room !== undefined && i.room !== room) return true;
    return false;
  });
  const removed = project.items.length < before;
  if (removed) project.updated_at = now();
  return { project, removed };
}

/** Seeds a project so a fresh demo account has something to look at. */
export function seedDemoProject(userId: string): void {
  if (listFor(userId).length > 0) return;
  const project = createProject(userId, {
    name: 'Calloway Residence',
    client: 'Calloway',
    notes: 'Mid-century leaning, warm woods, client dislikes chrome.'
  });
  addItems(userId, project.id, [
    { piece_id: 'fenwick-sideboard', room: 'dining room', quantity: 1, note: 'first choice for the long wall' },
    { piece_id: 'tiber-credenza', room: 'living room', quantity: 1, note: 'alternative if walnut reads too dark' }
  ]);
}

export const __testing = { reset: () => projectsByUser.clear() };
