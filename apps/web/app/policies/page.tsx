'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, StatCard } from '../../components/Card';
import { PageHeader } from '../../components/PageHeader';
import { RuleStatusBadge } from '../../components/RuleStatusBadge';
import {
  ApiError,
  describeChanges,
  getHistory,
  getPolicy,
  listPolicies,
  listServices,
  previewImpact,
  rollbackPolicy,
  savePolicy,
  toBody,
  type HistoryEntry,
  type Impact,
  type Policy,
  type PolicyBody,
  type PolicySummary,
} from '../../lib/policy-api';

const ADMIN_KEY_STORAGE = 'claimguard.adminKey';
const input =
  'w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none transition-colors focus:border-primary';
const btnPrimary =
  'inline-flex items-center justify-center rounded-2xl bg-primary px-5 py-2.5 text-sm font-medium text-on-primary shadow-float transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50';
const btnSecondary =
  'inline-flex items-center justify-center rounded-2xl bg-surface px-5 py-2.5 text-sm font-medium text-text shadow-float ring-1 ring-border transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50';

function when(iso: string | null) {
  if (!iso) return 'shipped with the rulebook';
  return new Date(iso).toLocaleString();
}

export default function PoliciesPage() {
  const [policies, setPolicies] = useState<PolicySummary[]>([]);
  const [services, setServices] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [live, setLive] = useState<Policy | null>(null);
  const [draft, setDraft] = useState<PolicyBody | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactFor, setImpactFor] = useState<string>('');
  const [reason, setReason] = useState('');
  const [adminKey, setAdminKey] = useState('');
  const [newProvider, setNewProvider] = useState('');
  const [busy, setBusy] = useState<'impact' | 'save' | 'rollback' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setAdminKey(sessionStorage.getItem(ADMIN_KEY_STORAGE) ?? '');
    Promise.all([listPolicies(), listServices()])
      .then(([p, s]) => {
        setPolicies(p);
        setServices(s);
        setSelected((cur) => cur ?? p[0]?.policy_id ?? null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load policies'));
  }, []);

  const load = useCallback(async (id: string) => {
    const [p, h, list] = await Promise.all([getPolicy(id), getHistory(id), listPolicies()]);
    setLive(p);
    setDraft(toBody(p));
    setHistory(h);
    setPolicies(list);
    setImpact(null);
    setImpactFor('');
  }, []);

  useEffect(() => {
    if (!selected) return;
    setError(null);
    load(selected).catch((e) => setError(e instanceof Error ? e.message : 'Failed to load policy'));
  }, [selected, load]);

  const changes = useMemo(() => (live && draft ? describeChanges(toBody(live), draft) : []), [live, draft]);
  const draftKey = useMemo(() => JSON.stringify(draft), [draft]);
  const impactIsFresh = impact !== null && impactFor === draftKey;
  const nextVersion = useMemo(() => {
    const m = live?.version.match(/^(\d+)\.(\d+)\.(\d+)$/);
    return m ? `${m[1]}.${Number(m[2]) + 1}.0` : '?';
  }, [live]);

  function update<K extends keyof PolicyBody>(key: K, value: PolicyBody[K]) {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
    setNotice(null);
  }

  function setServiceMap(key: 'max_unit_price' | 'max_quantity_per_line' | 'required_documents', code: string, raw: string) {
    if (!draft) return;
    const next = { ...draft[key] } as Record<string, string | number>;
    if (raw.trim() === '') delete next[code];
    else next[code] = key === 'required_documents' ? raw.trim() : Number(raw);
    update(key, next as PolicyBody[typeof key]);
  }

  function toggleAuth(code: string) {
    if (!draft) return;
    const has = draft.auth_required_services.includes(code);
    update(
      'auth_required_services',
      has ? draft.auth_required_services.filter((c) => c !== code) : [...draft.auth_required_services, code],
    );
  }

  function addProvider() {
    const id = newProvider.trim();
    if (!draft || !id || draft.allowed_providers.includes(id)) return;
    update('allowed_providers', [...draft.allowed_providers, id]);
    setNewProvider('');
  }

  function rememberKey(k: string) {
    setAdminKey(k);
    if (k) sessionStorage.setItem(ADMIN_KEY_STORAGE, k);
    else sessionStorage.removeItem(ADMIN_KEY_STORAGE);
  }

  function explain(e: unknown) {
    if (e instanceof ApiError) {
      if (e.status === 401) return 'That key was not accepted. Saving needs an admin key (REVIEWER_KEYS entry key:actor:admin).';
      if (e.status === 403) return 'This key belongs to a reviewer. Only admins can change payer policies.';
      if (e.status === 409) return `${e.message}. Someone else saved first. Reload to see their version, then re-apply your change.`;
      return e.message;
    }
    return e instanceof Error ? e.message : 'Request failed';
  }

  async function runImpact() {
    if (!selected || !draft) return;
    setBusy('impact');
    setError(null);
    try {
      setImpact(await previewImpact(selected, draft));
      setImpactFor(draftKey);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!selected || !draft || !live) return;
    setBusy('save');
    setError(null);
    try {
      const res = await savePolicy(selected, live.version, reason.trim(), draft, adminKey);
      await load(selected);
      setReason('');
      setNotice(`Saved ${selected} v${res.policy.version}. New validations use it immediately, and the change is in the audit log.`);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }

  async function restore(entry: HistoryEntry) {
    if (!selected || !live) return;
    if (reason.trim().length < 5) {
      setError('Write a reason (at least 5 characters) before restoring a version.');
      return;
    }
    setBusy('rollback');
    setError(null);
    try {
      const res = await rollbackPolicy(selected, live.version, entry.version, reason.trim(), adminKey);
      await load(selected);
      setReason('');
      setNotice(`Restored the content of v${entry.version} as new version v${res.policy.version}.`);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  }

  const canSave = changes.length > 0 && reason.trim().length >= 5 && adminKey.length > 0 && busy === null;
  const rows = useMemo(() => {
    if (!draft) return [];
    const inPolicy = new Set([
      ...Object.keys(draft.max_unit_price),
      ...Object.keys(draft.max_quantity_per_line),
      ...Object.keys(draft.required_documents),
      ...draft.auth_required_services,
    ]);
    return [...new Set([...services, ...inPolicy])].sort();
  }, [draft, services]);

  return (
    <main className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Payer rules"
        description="Edit the payer policies the rule engine applies. Every save becomes a new version, is audited, and can be restored."
      />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Payer policies">
        {policies.map((p) => (
          <button
            key={p.policy_id}
            role="tab"
            aria-selected={selected === p.policy_id}
            onClick={() => setSelected(p.policy_id)}
            className={
              selected === p.policy_id
                ? 'rounded-2xl bg-primary px-4 py-2 text-sm font-medium text-on-primary shadow-float'
                : 'rounded-2xl bg-surface px-4 py-2 text-sm font-medium text-text-muted shadow-float transition-colors hover:text-text'
            }
          >
            {p.policy_id} <span className="ml-1 opacity-75">v{p.version}</span>
          </button>
        ))}
      </div>

      {error && !draft && (
        <Card className="ring-1 ring-critical/30" role="alert">
          <p className="text-sm text-critical">{error}</p>
        </Card>
      )}

      {draft && live && (
        <>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-6">
            <Card>
              <h2 className="text-lg font-semibold text-text">General</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <label className="block text-sm">
                  <span className="text-text-muted">Payer</span>
                  <input className={`${input} mt-1`} value={draft.payer_id} onChange={(e) => update('payer_id', e.target.value)} />
                </label>
                <label className="block text-sm">
                  <span className="text-text-muted">Currency (R015)</span>
                  <input
                    className={`${input} mt-1 uppercase`}
                    maxLength={3}
                    value={draft.currency}
                    onChange={(e) => update('currency', e.target.value.toUpperCase())}
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-text-muted">Submission window, days (R014)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className={`${input} mt-1 tabular-nums`}
                    value={draft.submission_window_days}
                    onChange={(e) => update('submission_window_days', Number(e.target.value))}
                  />
                </label>
              </div>
            </Card>

            <Card>
              <h2 className="text-lg font-semibold text-text">Provider network (R005)</h2>
              <p className="mt-1 text-sm text-text-muted">Claims from providers not listed here fail R005.</p>
              <ul className="mt-4 flex flex-wrap gap-2">
                {draft.allowed_providers.map((p) => (
                  <li key={p} className="inline-flex items-center gap-1 rounded-pill bg-primary-subtle py-1 pl-3 pr-1 text-sm text-text">
                    {p}
                    <button
                      aria-label={`Remove ${p}`}
                      className="rounded-full px-2 text-text-muted hover:bg-surface hover:text-critical"
                      onClick={() => update('allowed_providers', draft.allowed_providers.filter((x) => x !== p))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="mt-3 flex max-w-sm gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  addProvider();
                }}
              >
                <input
                  className={input}
                  placeholder="EDU-PROV-04"
                  aria-label="New provider id"
                  value={newProvider}
                  onChange={(e) => setNewProvider(e.target.value)}
                />
                <button type="submit" className={btnSecondary} disabled={!newProvider.trim()}>
                  Add
                </button>
              </form>
            </Card>

            <Card>
              <h2 className="text-lg font-semibold text-text">Services</h2>
              <p className="mt-1 text-sm text-text-muted">
                Leave a cell empty to remove that limit or requirement. Empty limits make R013 report “unable to assess”.
              </p>
              <div className="mt-4 overflow-x-auto scrollbar-subtle">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="bg-surface-muted text-xs text-text-faint">
                      <th className="px-3 py-2">Service</th>
                      <th className="px-3 py-2">Needs authorization (R008/R009)</th>
                      <th className="px-3 py-2">Required document (R010)</th>
                      <th className="px-3 py-2">Max unit price (R013)</th>
                      <th className="px-3 py-2">Max qty per line (R013)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((code) => (
                      <tr key={code} className="border-b border-border last:border-0">
                        <td className="px-3 py-2 font-medium text-text">{code}</td>
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[var(--color-primary)]"
                            aria-label={`${code} needs authorization`}
                            checked={draft.auth_required_services.includes(code)}
                            onChange={() => toggleAuth(code)}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            className={input}
                            placeholder="none"
                            aria-label={`${code} required document`}
                            value={draft.required_documents[code] ?? ''}
                            onChange={(e) => setServiceMap('required_documents', code, e.target.value)}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            className={`${input} tabular-nums`}
                            aria-label={`${code} max unit price`}
                            value={draft.max_unit_price[code] ?? ''}
                            onChange={(e) => setServiceMap('max_unit_price', code, e.target.value)}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min={1}
                            step="1"
                            className={`${input} tabular-nums`}
                            aria-label={`${code} max quantity per line`}
                            value={draft.max_quantity_per_line[code] ?? ''}
                            onChange={(e) => setServiceMap('max_quantity_per_line', code, e.target.value)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

          </div>

          <aside className="space-y-4 xl:sticky xl:top-6 xl:self-start">
            <Card>
              <h2 className="text-lg font-semibold text-text">Review and save</h2>
              <p className="mt-1 text-sm text-text-muted">
                Live: v{live.version}. Saving creates v{nextVersion}.
              </p>
              {changes.length === 0 ? (
                <p className="mt-4 text-sm text-text-faint">No changes yet.</p>
              ) : (
                <ul className="mt-4 space-y-1 rounded-xl bg-surface-muted p-3 font-mono text-xs text-text">
                  {changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}
              <button className={`${btnSecondary} mt-4 w-full`} onClick={runImpact} disabled={changes.length === 0 || busy !== null}>
                {busy === 'impact' ? 'Evaluating claims…' : impactIsFresh ? 'Impact is up to date' : 'Preview impact on claims'}
              </button>
              <label className="mt-4 block text-sm">
                <span className="text-text-muted">Reason (recorded in the audit log)</span>
                <textarea
                  className={`${input} mt-1 min-h-20`}
                  maxLength={500}
                  placeholder="e.g. Payer memo 2026-12: window reduced to 45 days"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <label className="mt-3 block text-sm">
                <span className="text-text-muted">Admin key</span>
                <input
                  type="password"
                  autoComplete="off"
                  className={`${input} mt-1`}
                  value={adminKey}
                  onChange={(e) => rememberKey(e.target.value)}
                />
                <span className="mt-1 block text-xs text-text-faint">Kept for this browser tab only.</span>
              </label>
              <button className={`${btnPrimary} mt-4 w-full`} onClick={save} disabled={!canSave}>
                {busy === 'save' ? 'Saving…' : `Save as v${nextVersion}`}
              </button>
              {error && (
                <p role="alert" className="mt-3 rounded-xl bg-critical/10 px-3 py-2 text-sm text-critical">
                  {error}
                </p>
              )}
              {notice && (
                <p role="status" className="mt-3 rounded-xl bg-success/10 px-3 py-2 text-sm text-success">
                  {notice}
                </p>
              )}
              {changes.length > 0 && !impactIsFresh && (
                <p className="mt-2 text-xs text-text-faint">Tip: preview the impact before saving.</p>
              )}
              {changes.length > 0 && (
                <button
                  className="mt-3 w-full text-sm text-text-muted hover:text-text"
                  onClick={() => {
                    setDraft(toBody(live));
                    setImpact(null);
                  }}
                >
                  Discard changes
                </button>
              )}
            </Card>
          </aside>
        </div>
          <div className="space-y-6">
            {impact && (
              <Card>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-semibold text-text">What would change</h2>
                  {!impactIsFresh && <span className="text-xs text-high">Draft edited since this preview. Run it again.</span>}
                </div>
                <p className="mt-1 text-sm text-text-muted">
                  Every {impact.policy_id} claim in the development set, evaluated with v{impact.live_version} and with your draft.
                </p>
                {impact.validation_errors.length > 0 && (
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-critical">
                    {impact.validation_errors.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                )}
                <div className="mt-4 grid gap-4 sm:grid-cols-4">
                  <StatCard label="Claims evaluated" value={impact.n_claims} />
                  <StatCard label="Claims changed" value={impact.n_claims_changed} />
                  <StatCard label="New failures" value={impact.new_failures} />
                  <StatCard label="Cleared failures" value={impact.cleared_failures} />
                </div>
                {impact.transitions.length > 0 ? (
                  <>
                    <table className="mt-6 w-full text-left text-sm">
                      <thead>
                        <tr className="bg-surface-muted text-xs text-text-faint">
                          <th className="px-3 py-2">Rule</th>
                          <th className="px-3 py-2">From</th>
                          <th className="px-3 py-2">To</th>
                          <th className="px-3 py-2 text-right">Findings</th>
                        </tr>
                      </thead>
                      <tbody>
                        {impact.transitions.map((t) => (
                          <tr key={`${t.rule_id}-${t.before}-${t.after}`} className="border-b border-border last:border-0">
                            <td className="px-3 py-2 font-medium">{t.rule_id}</td>
                            <td className="px-3 py-2"><RuleStatusBadge status={t.before} /></td>
                            <td className="px-3 py-2"><RuleStatusBadge status={t.after} /></td>
                            <td className="px-3 py-2 text-right tabular-nums">{t.count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <details className="mt-4 text-sm">
                      <summary className="cursor-pointer text-text-muted">Example claims ({impact.sample.length})</summary>
                      <ul className="mt-2 space-y-2">
                        {impact.sample.map((s) => (
                          <li key={s.claim_id} className="rounded-xl bg-surface-muted px-3 py-2">
                            <span className="font-mono text-xs">{s.claim_id}</span>
                            {s.changes.map((c) => (
                              <span key={c.rule_id} className="ml-2 text-text-muted">
                                {c.rule_id}: {c.before} → {c.after} ({c.explanation})
                              </span>
                            ))}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </>
                ) : (
                  <p className="mt-4 text-sm text-text-muted">No finding changes on these claims.</p>
                )}
              </Card>
            )}
  
            <Card>
              <h2 className="text-lg font-semibold text-text">Version history</h2>
              <ol className="mt-4 space-y-4">
                {history.map((h) => (
                  <li key={h.version} className="border-l-2 border-border pl-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-text">v{h.version}</span>
                      <span className="rounded-pill bg-surface-muted px-2 py-0.5 text-xs text-text-muted">{h.action}</span>
                      {h.is_current && (
                        <span className="rounded-pill bg-success/15 px-2 py-0.5 text-xs font-semibold text-success">live</span>
                      )}
                      <span className="text-xs text-text-faint">
                        {h.actor} · {when(h.changed_at)}
                      </span>
                      {!h.is_current && (
                        <button
                          className="ml-auto text-xs font-medium text-primary hover:underline disabled:opacity-50"
                          disabled={busy !== null || !adminKey}
                          title={adminKey ? 'Creates a new version with this content' : 'Enter an admin key first'}
                          onClick={() => restore(h)}
                        >
                          Restore this version
                        </button>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-text-muted">{h.reason}</p>
                    {h.changes.length > 0 && (
                      <ul className="mt-1 space-y-0.5 font-mono text-xs text-text-muted">
                        {h.changes.map((c) => (
                          <li key={c}>{c}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            </Card>
          </div>
        </>
      )}
    </main>
  );
}
