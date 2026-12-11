import type {
  QueueResponse,
  FilterOptions,
  GroupDetailResponse,
  Filters,
} from './types';

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json();
}

export async function getMe(): Promise<{ reviewer: string }> {
  return json(await fetch('/api/me'));
}

export async function getFilters(): Promise<FilterOptions> {
  return json(await fetch('/api/filters'));
}

export async function getQueue(
  f: Filters,
  sort: string,
  direction: string,
  limit = 100,
  offset = 0
): Promise<QueueResponse> {
  const p = new URLSearchParams();
  if (f.part_category) p.set('part_category', f.part_category);
  if (f.material) p.set('material', f.material);
  if (f.machine_type) p.set('machine_type', f.machine_type);
  if (f.spans_models) p.set('spans_models', 'true');
  if (f.spans_machine_types) p.set('spans_machine_types', 'true');
  if (f.spans_plants) p.set('spans_plants', 'true');
  if (f.model) p.set('model', f.model);
  if (f.plant) p.set('plant', f.plant);
  if (f.supplier) p.set('supplier', f.supplier);
  if (f.min_savings) p.set('min_savings', f.min_savings);
  if (f.min_similarity) p.set('min_similarity', f.min_similarity);
  if (f.status) p.set('status', f.status);
  if (f.normalized) p.set('normalized', f.normalized);
  if (f.min_group_size) p.set('min_group_size', f.min_group_size);
  p.set('sort', sort);
  p.set('direction', direction);
  p.set('limit', String(limit));
  p.set('offset', String(offset));
  return json(await fetch(`/api/queue?${p.toString()}`));
}

export async function getGroup(groupId: string): Promise<GroupDetailResponse> {
  return json(await fetch(`/api/groups/${groupId}`));
}

export async function setDisposition(
  groupId: string,
  status: string,
  notes: string
): Promise<void> {
  await json(
    await fetch(`/api/groups/${groupId}/disposition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, notes }),
    })
  );
}

export interface ChatResponse {
  conversation_id: string | null;
  message_id: string | null;
  status: string | null;
  answer: string | null;
  sql: string | null;
  columns: string[];
  rows: (string | number | null)[][];
  error: string | null;
  plan?: string | null; // Genie's plain-English description of the query it wrote
}

export interface GenieProgress {
  status: string; // SUBMITTED, FETCHING_METADATA, FILTERING_CONTEXT, ASKING_AI, PENDING_WAREHOUSE, EXECUTING_QUERY, ...
  plan?: string | null;
}

/** Ask Genie and report its stage as it works (polls /api/chat/status). */
export async function askGenieLive(
  question: string,
  conversationId: string | null,
  onProgress: (p: GenieProgress) => void
): Promise<ChatResponse> {
  const r = await fetch('/api/chat/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, conversation_id: conversationId }),
  });
  if (r.status === 404) return askGenie(question, conversationId); // older backend
  const ids = await json<{ conversation_id: string; message_id: string }>(r);
  onProgress({ status: 'SUBMITTED' });
  const deadline = Date.now() + 120_000;
  for (;;) {
    await new Promise((res) => setTimeout(res, 1200));
    const st = await json<ChatResponse & { done?: boolean; status: string; plan?: string | null }>(
      await fetch(`/api/chat/status?conversation_id=${encodeURIComponent(ids.conversation_id)}&message_id=${encodeURIComponent(ids.message_id)}`)
    );
    if (st.done) return st as ChatResponse;
    onProgress({ status: st.status ?? 'SUBMITTED', plan: st.plan });
    if (Date.now() > deadline) {
      return { ...ids, status: 'TIMEOUT', answer: null, sql: null, columns: [], rows: [],
        error: 'Genie is still working on this question. Try again in a moment.' };
    }
  }
}

export async function askGenie(
  question: string,
  conversationId: string | null
): Promise<ChatResponse> {
  return json(
    await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, conversation_id: conversationId }),
    })
  );
}

export async function setNormalize(
  groupId: string,
  enterprise_part_number: string,
  notes: string
): Promise<void> {
  await json(
    await fetch(`/api/groups/${groupId}/normalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enterprise_part_number, notes }),
    })
  );
}

// ---- v2 3D view ----
import type { BlockInfo, CloseupResponse, LocateResponse, NeighborsResponse, ProjectionPayload } from './components/viz/types';

export async function getBlocks(): Promise<BlockInfo[]> {
  return json(await fetch('/api/viz/blocks'));
}

export async function getProjection(
  scope: 'global' | 'block',
  blockKey: string | undefined,
  method: 'umap' | 'pca'
): Promise<ProjectionPayload> {
  const p = new URLSearchParams({ scope, method });
  if (blockKey) p.set('block_key', blockKey);
  return json(await fetch(`/api/viz/projection?${p.toString()}`));
}

export async function getNeighbors(partId: string, k = 10): Promise<NeighborsResponse> {
  return json(await fetch(`/api/viz/parts/${encodeURIComponent(partId)}/neighbors?k=${k}`));
}

export async function locateOnMap(req: {
  group_ids?: string[];
  part_ids?: string[];
  part_numbers?: string[];
}): Promise<LocateResponse> {
  return json(
    await fetch('/api/viz/locate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
  );
}

export async function getCloseup(groupId: string, k = 6): Promise<CloseupResponse> {
  return json(await fetch(`/api/viz/groups/${encodeURIComponent(groupId)}/closeup?k=${k}`));
}

export interface Summary {
  parts: number;
  identified_groups: number;
  identified_savings: number;
  parts_in_groups: number;
  validated_groups: number;
  validated_savings: number;
  reviewers: number;
  last_validated_at: string | null;
  links?: { dashboard?: string; catalog?: string };
}

export async function getSummary(): Promise<Summary> {
  return json(await fetch('/api/summary'));
}

export async function resetDemo(): Promise<void> {
  await json(await fetch('/api/admin/reset-demo', { method: 'POST' }));
}
