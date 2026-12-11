// Payer-policy management API. Reads use the shared API key; writes need an ADMIN key that the user types
// into the page (kept in sessionStorage). It is deliberately not a NEXT_PUBLIC_* variable: those are
// compiled into the JavaScript bundle that every visitor downloads.

const API_BASE_URL = typeof window !== 'undefined' ? '/api' : (process.env.NEXT_PUBLIC_API_URL ?? 'http://127.0.0.1:4001');
const API_KEY = process.env.NEXT_PUBLIC_API_KEY ?? 'dev-local-key';

export type PolicyBody = {
  payer_id: string;
  currency: string;
  submission_window_days: number;
  allowed_providers: string[];
  auth_required_services: string[];
  required_documents: Record<string, string>;
  max_unit_price: Record<string, number>;
  max_quantity_per_line: Record<string, number>;
};

export type Policy = PolicyBody & { policy_id: string; version: string };

export type PolicySummary = {
  policy_id: string;
  version: string;
  payer_id: string;
  currency: string;
  n_providers: number;
  updated_at: string | null;
  n_versions: number;
};

export type HistoryEntry = {
  policy_id: string;
  version: string;
  previous_version: string | null;
  action: 'baseline' | 'edit' | 'rollback';
  actor: string;
  reason: string;
  changed_at: string | null;
  policy_sha256: string;
  changes: string[];
  is_current: boolean;
};

export type Impact = {
  policy_id: string;
  live_version: string;
  validation_errors: string[];
  n_claims: number;
  n_claims_changed: number;
  new_failures: number;
  cleared_failures: number;
  by_rule: Record<string, number>;
  transitions: { rule_id: string; before: string; after: string; count: number }[];
  sample: { claim_id: string; changes: { rule_id: string; before: string; after: string; explanation: string }[] }[];
  dataset: string;
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}, key: string = API_KEY): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { 'x-api-key': key, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') message = body.detail;
      else if (Array.isArray(body.detail))
        // FastAPI/pydantic validation errors: [{loc: [...], msg}]
        message = body.detail
          .map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).slice(1).join('.')}: ${d.msg}`)
          .join('; ');
    } catch {
      /* keep the status text */
    }
    throw new ApiError(response.status, message);
  }
  return response.json() as Promise<T>;
}

export const listPolicies = () => call<PolicySummary[]>('/v1/policies');
export const listServices = () => call<string[]>('/v1/services');
export const getPolicy = (id: string) => call<Policy>(`/v1/policies/${encodeURIComponent(id)}`);
export const getHistory = (id: string) => call<HistoryEntry[]>(`/v1/policies/${encodeURIComponent(id)}/history`);

export const previewImpact = (id: string, draft: PolicyBody) =>
  call<Impact>(`/v1/policies/${encodeURIComponent(id)}/impact`, { method: 'POST', body: JSON.stringify(draft) });

export const savePolicy = (id: string, baseVersion: string, reason: string, draft: PolicyBody, adminKey: string) =>
  call<{ policy: Policy; changes: string[] }>(
    `/v1/policies/${encodeURIComponent(id)}`,
    { method: 'PUT', body: JSON.stringify({ base_version: baseVersion, reason, policy: draft }) },
    adminKey,
  );

export const rollbackPolicy = (id: string, baseVersion: string, targetVersion: string, reason: string, adminKey: string) =>
  call<{ policy: Policy; changes: string[] }>(
    `/v1/policies/${encodeURIComponent(id)}/rollback`,
    { method: 'POST', body: JSON.stringify({ base_version: baseVersion, target_version: targetVersion, reason }) },
    adminKey,
  );

export function toBody(p: Policy): PolicyBody {
  const { policy_id: _id, version: _v, ...body } = p;
  void _id;
  void _v;
  return body as PolicyBody;
}

/** Client-side preview of what a save will record (the server's diff is authoritative). */
export function describeChanges(before: PolicyBody, after: PolicyBody): string[] {
  const out: string[] = [];
  const keys = Object.keys({ ...before, ...after }) as (keyof PolicyBody)[];
  for (const key of keys.sort()) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (Array.isArray(a) && Array.isArray(b)) {
      const added = b.filter((x) => !a.includes(x));
      const removed = a.filter((x) => !b.includes(x));
      if (added.length) out.push(`${key}: +${added.join(', +')}`);
      if (removed.length) out.push(`${key}: -${removed.join(', -')}`);
    } else if (a && b && typeof a === 'object' && typeof b === 'object') {
      const ao = a as Record<string, unknown>;
      const bo = b as Record<string, unknown>;
      for (const k of [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()) {
        if (ao[k] !== bo[k]) out.push(`${key}[${k}]: ${ao[k] ?? '∅'} → ${bo[k] ?? '∅'}`);
      }
    } else {
      out.push(`${key}: ${String(a)} → ${String(b)}`);
    }
  }
  return out;
}
