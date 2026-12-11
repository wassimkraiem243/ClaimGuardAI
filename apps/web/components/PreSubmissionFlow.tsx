'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, StatCard } from './Card';
import { PageHeader } from './PageHeader';
import { RuleStatusBadge } from './RuleStatusBadge';
import { HumanReviewPanel } from './HumanReviewPanel';
import { AuditTrailPanel } from './AuditTrailPanel';
import { DocumentPanel } from './DocumentPanel';
import type { Attachment } from '../lib/document-api';
import {
  fetchPolicy,
  fetchRuleCatalog,
  ingestClaimFile,
  routeReview,
  validateClaimEnvelope,
  validateClaimStreaming,
  type NormalizedClaim,
  type RouteReviewResponse,
  type RuleCatalogEntry,
  type RuleResultRow,
  type ValidationResponse,
} from '../lib/phase1-api';

type FlowStep = 'ingest' | 'review' | 'validate' | 'results';

function formatUserError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

const STEPS: { id: FlowStep; label: string; hint: string }[] = [
  { id: 'ingest', label: 'Upload claim', hint: 'JSONL, ZIP, FHIR, or legacy CSV' },
  { id: 'review', label: 'Review envelope', hint: 'Confirm normalized claim data' },
  { id: 'validate', label: 'Run rules', hint: '15 payer pre-submission checks' },
  { id: 'results', label: 'Review results', hint: 'Evidence, severity, corrective actions' },
];

function statusCounts(results: RuleResultRow[]) {
  const counts: Record<string, number> = {};
  for (const r of results) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
  }
  return counts;
}

/** One primary state for the claim (human review wins over failed). */
type DisplayState = 'HUMAN_REVIEW' | 'FAILED' | 'CLEARED';

function isAmbiguousRuleResult(r: RuleResultRow): boolean {
  return r.status === 'UNABLE_TO_ASSESS' || r.status === 'NOT_IMPLEMENTED';
}

function deriveDisplayState(results: RuleResultRow[]): DisplayState {
  if (results.some(isAmbiguousRuleResult)) return 'HUMAN_REVIEW';
  if (results.some((r) => r.status === 'FAIL')) return 'FAILED';
  return 'CLEARED';
}

function displayStateBanner(
  state: DisplayState,
  failCount: number,
  humanReviewCount: number,
): string {
  if (state === 'HUMAN_REVIEW') {
    if (failCount > 0) {
      return `This claim is routed to a human reviewer (${humanReviewCount} ambiguous rule(s), ${failCount} failure(s) in the same run). Do not treat it as auto-failed or auto-cleared.`;
    }
    return 'This claim is routed to a human reviewer because at least one rule could not be decided automatically.';
  }
  if (state === 'FAILED') {
    return 'Clear rule failures were found. Correct the claim before submission.';
  }
  return 'No issues detected by these payer rules. This is not a payer approval or clinical decision.';
}

const DISPLAY_STATE: Record<
  DisplayState,
  { outcomeLabel: string; outcomeSub: string; bannerClass: string }
> = {
  HUMAN_REVIEW: {
    outcomeLabel: 'Human review',
    outcomeSub: 'Routed to a reviewer',
    bannerClass: 'border-high/30 bg-high/10 text-high',
  },
  FAILED: {
    outcomeLabel: 'Failed',
    outcomeSub: 'Fix before submit',
    bannerClass: 'border-critical/30 bg-critical/10 text-critical',
  },
  CLEARED: {
    outcomeLabel: 'Cleared',
    outcomeSub: 'No blocking rules',
    bannerClass: 'border-success/30 bg-success/10 text-success',
  },
};

function stepIndex(step: FlowStep): number {
  return STEPS.findIndex((s) => s.id === step);
}

function resolveActiveStep(
  claimsLength: number,
  envelope: Record<string, unknown> | null,
  validation: ValidationResponse | null,
): FlowStep {
  if (validation) return 'results';
  if (envelope) return 'validate';
  if (claimsLength > 0) return 'review';
  return 'ingest';
}

function PrimaryButton({
  children,
  onClick,
  disabled,
  type = 'button',
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center justify-center rounded-2xl bg-primary px-5 py-2.5 text-sm font-medium text-on-primary shadow-float transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function SecondaryButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center justify-center rounded-2xl bg-surface px-5 py-2.5 text-sm font-medium text-text-muted shadow-float transition-colors hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function PreSubmissionFlow() {
  const [claims, setClaims] = useState<NormalizedClaim[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [pasteJson, setPasteJson] = useState('');
  const [ingestMode, setIngestMode] = useState<'file' | 'paste'>('file');
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [routing, setRouting] = useState<RouteReviewResponse | null>(null);
  const [auditRefresh, setAuditRefresh] = useState(0);
  const [streamRulesDone, setStreamRulesDone] = useState(0);
  const [useStreaming, setUseStreaming] = useState(true);
  const [rules, setRules] = useState<RuleCatalogEntry[] | null>(null);
  const [policyPreview, setPolicyPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultFilter, setResultFilter] = useState<'all' | 'issues'>('issues');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const selected = claims[selectedIdx] ?? null;
  const envelope = selected?.envelope ?? null;
  const activeStep = resolveActiveStep(claims.length, envelope, validation);
  const activeIdx = stepIndex(activeStep);

  const resultsByRule = useMemo(() => {
    const map = new Map<string, RuleResultRow>();
    if (validation) {
      for (const r of validation.results) map.set(r.rule_id, r);
    }
    return map;
  }, [validation]);

  const ruleTitleById = useMemo(() => {
    const map = new Map<string, string>();
    if (rules) {
      for (const r of rules) map.set(r.rule_id, r.title);
    }
    return map;
  }, [rules]);

  const failCount = useMemo(() => {
    if (!validation) return 0;
    return validation.results.filter((r) => r.status === 'FAIL').length;
  }, [validation]);

  const humanReviewCount = useMemo(() => {
    if (!validation) return 0;
    return validation.results.filter(isAmbiguousRuleResult).length;
  }, [validation]);

  const needsAttention = failCount + humanReviewCount;

  const displayState = useMemo(
    () => (validation ? deriveDisplayState(validation.results) : null),
    [validation],
  );

  const passCount = validation?.results.filter((r) => r.status === 'PASS').length ?? 0;
  const counts = validation ? statusCounts(validation.results) : null;

  const filteredResults = useMemo(() => {
    if (!validation) return [];
    if (resultFilter === 'all') return validation.results;
    return validation.results.filter(
      (r) => r.status === 'FAIL' || isAmbiguousRuleResult(r),
    );
  }, [validation, resultFilter]);

  useEffect(() => {
    fetchRuleCatalog()
      .then(setRules)
      .catch(() => {
        /* catalog is optional for the flow */
      });
  }, []);

  const scrollToResults = useCallback(() => {
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setValidation(null);
    setRouting(null);
    setPolicyPreview(null);
    setBusy('Normalizing your claim…');
    try {
      const normalized = await ingestClaimFile(file);
      setClaims(normalized);
      setSelectedIdx(0);
    } catch (err) {
      console.error('Ingest failed', err);
      setError(formatUserError(err, 'Ingest failed — see browser console for details.'));
      setClaims([]);
    } finally {
      setBusy(null);
      e.target.value = '';
    }
  }

  async function onPasteIngest() {
    setError(null);
    setValidation(null);
    setRouting(null);
    setPolicyPreview(null);
    setBusy('Parsing pasted JSON…');
    try {
      const parsed = JSON.parse(pasteJson) as Record<string, unknown>;
      const blob = new Blob([JSON.stringify(parsed) + '\n'], { type: 'application/jsonl' });
      const file = new File([blob], 'pasted.jsonl', { type: 'application/jsonl' });
      const normalized = await ingestClaimFile(file);
      setClaims(normalized);
      setSelectedIdx(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON');
    } finally {
      setBusy(null);
    }
  }

  async function finishValidation(resp: ValidationResponse) {
    setValidation(resp);
    setStreamRulesDone(15);
    const pid = resp.run.policy_id;
    if (pid) {
      const pol = await fetchPolicy(pid);
      setPolicyPreview(JSON.stringify(pol, null, 2));
    }
    try {
      setRouting(await routeReview(envelope!));
    } catch {
      setRouting(null);
    }
    setAuditRefresh((n) => n + 1);
    window.requestAnimationFrame(() => scrollToResults());
  }

  async function onValidate() {
    if (!envelope) {
      setError('Upload or paste a claim first.');
      return;
    }
    setError(null);
    setRouting(null);
    setStreamRulesDone(0);
    setBusy('Running payer rules R001–R015…');
    setPolicyPreview(null);
    try {
      if (useStreaming && typeof WebSocket !== 'undefined') {
        await new Promise<void>((resolve, reject) => {
          validateClaimStreaming(envelope, {
            onRule: () => setStreamRulesDone((n) => n + 1),
            onComplete: (resp) => {
              finishValidation(resp).then(resolve).catch(reject);
            },
            onError: (msg) => reject(new Error(msg)),
          });
        });
      } else {
        await finishValidation(await validateClaimEnvelope(envelope));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed');
      setValidation(null);
      setRouting(null);
    } finally {
      setBusy(null);
    }
  }

  function onAttach(attachment: Attachment) {
    setClaims((all) =>
      all.map((c, i) => {
        if (i !== selectedIdx) return c;
        const old = Array.isArray(c.envelope.attachments) ? c.envelope.attachments : [];
        // the same file confirmed again replaces its earlier entry
        const kept = old.filter((a) => a?.attachment_id !== attachment.attachment_id);
        return { ...c, envelope: { ...c.envelope, attachments: [...kept, attachment] } };
      }),
    );
    setValidation(null); // the claim changed: earlier results no longer apply
    setRouting(null);
    setAuditRefresh((n) => n + 1);
  }

  function resetFlow() {
    setClaims([]);
    setSelectedIdx(0);
    setPasteJson('');
    setValidation(null);
    setRouting(null);
    setPolicyPreview(null);
    setError(null);
    setResultFilter('issues');
    setStreamRulesDone(0);
  }

  return (
    <main className="mx-auto max-w-6xl">
      <PageHeader
        title="Pre-submission validation"
        description="Upload a claim, review the normalized envelope, then run payer rules before you submit."
      />

      {/* Step progress */}
      <nav aria-label="Validation progress" className="mb-8">
        <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((step, i) => {
            const done = i < activeIdx;
            const current = i === activeIdx;
            return (
              <li
                key={step.id}
                className={`rounded-2xl border p-4 transition-colors ${
                  current
                    ? 'border-primary bg-primary-subtle shadow-float'
                    : done
                      ? 'border-success/30 bg-surface'
                      : 'border-border bg-surface-muted/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-sm font-bold ${
                      current
                        ? 'bg-primary text-on-primary'
                        : done
                          ? 'bg-success/15 text-success'
                          : 'bg-surface text-text-faint'
                    }`}
                    aria-hidden="true"
                  >
                    {done ? '✓' : i + 1}
                  </span>
                  <div className="min-w-0">
                    <p
                      className={`text-sm font-semibold ${current ? 'text-primary' : 'text-text'}`}
                    >
                      {step.label}
                    </p>
                    <p className="mt-0.5 text-xs text-text-muted">{step.hint}</p>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </nav>

      {busy && (
        <div
          role="status"
          className="mb-6 flex items-center gap-3 rounded-2xl border border-primary/20 bg-primary-subtle px-4 py-3 text-sm text-primary"
        >
          <span
            className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent"
            aria-hidden="true"
          />
          {busy}
        </div>
      )}

      {error && (
        <Card className="mb-6 border border-critical/20" role="alert">
          <p className="font-medium text-critical">Something went wrong</p>
          <p className="mt-2 whitespace-pre-wrap break-words font-mono text-xs text-text-muted">
            {error || 'Unknown error — open DevTools (F12) → Console for details.'}
          </p>
        </Card>
      )}

      <div className="space-y-6">
        {/* Step 1: Ingest */}
        <Card>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-text">1. Bring in a claim</h2>
              <p className="mt-1 text-sm text-text-muted">
                Use <strong className="font-medium text-text">claims.jsonl</strong> or{' '}
                <strong className="font-medium text-text">fhir_bundles.jsonl</strong> from the pack, a
                single envelope or FHIR bundle as <strong className="font-medium text-text">.json</strong>,
                or zip the whole <strong className="font-medium text-text">csv/</strong> folder (all five
                CSV files). Do not upload <strong className="font-medium text-text">claims.csv</strong>{' '}
                alone; legacy wide <strong className="font-medium text-text">.csv</strong> is a separate
                demo format.
              </p>
            </div>
            {claims.length > 0 && (
              <SecondaryButton onClick={resetFlow}>Start over</SecondaryButton>
            )}
          </div>

          <div
            className="mt-5 inline-flex rounded-2xl bg-surface-muted p-1"
            role="tablist"
            aria-label="Ingest method"
          >
            <button
              type="button"
              role="tab"
              aria-selected={ingestMode === 'file'}
              onClick={() => setIngestMode('file')}
              className={`rounded-xl px-4 py-2 text-sm font-medium transition-colors ${
                ingestMode === 'file'
                  ? 'bg-primary text-on-primary'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Upload file
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ingestMode === 'paste'}
              onClick={() => setIngestMode('paste')}
              className={`rounded-xl px-4 py-2 text-sm font-medium transition-colors ${
                ingestMode === 'paste'
                  ? 'bg-primary text-on-primary'
                  : 'text-text-muted hover:text-text'
              }`}
            >
              Paste JSON
            </button>
          </div>

          {ingestMode === 'file' ? (
            <div className="mt-5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".jsonl,.json,.zip,.csv"
                onChange={onFileChange}
                className="sr-only"
                id="claim-file-input"
              />
              <label
                htmlFor="claim-file-input"
                className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-border bg-surface-muted/50 px-6 py-12 transition-colors hover:border-primary hover:bg-primary-subtle/40"
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-subtle text-primary">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M12 16V8m0 0l-3 3m3-3l3 3M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="mt-4 text-sm font-semibold text-text">
                  Drop a file here or click to browse
                </span>
                <span className="mt-1 text-xs text-text-muted">
                  Max 5 MB. Examples:{' '}
                  <code className="rounded bg-surface px-1 font-mono">claims.jsonl</code>,{' '}
                  <code className="rounded bg-surface px-1 font-mono">fhir_bundles.jsonl</code>, or{' '}
                  <code className="rounded bg-surface px-1 font-mono">development.zip</code> (zipped
                  csv folder)
                </span>
              </label>
              <div className="mt-4 flex flex-wrap gap-2">
                <SecondaryButton onClick={() => fileInputRef.current?.click()}>
                  Choose file
                </SecondaryButton>
              </div>
            </div>
          ) : (
            <div className="mt-5">
              <label htmlFor="paste-json" className="text-sm font-medium text-text">
                Claim envelope JSON
              </label>
              <p className="mt-1 text-xs text-text-muted">
                One normalized envelope only. For FHIR bundles, JSONL files, or CSV packs, use Upload
                file.
              </p>
              <textarea
                id="paste-json"
                value={pasteJson}
                onChange={(e) => setPasteJson(e.target.value)}
                rows={8}
                className="mt-2 w-full rounded-2xl border border-border bg-surface-muted/30 px-4 py-3 font-mono text-xs text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                placeholder='{"schema_version":"1.0.0","claim_id":"...", ...}'
              />
              <div className="mt-4">
                <PrimaryButton onClick={onPasteIngest} disabled={!pasteJson.trim()}>
                  Parse and normalize
                </PrimaryButton>
              </div>
            </div>
          )}

          {claims.length > 0 && (
            <div className="mt-6 rounded-2xl bg-success/10 px-4 py-3 text-sm text-success">
              <strong>{claims.length}</strong> claim{claims.length === 1 ? '' : 's'} ready for
              review, then continue to step 2 below.
            </div>
          )}
        </Card>

        {/* Step 2: Review */}
        <Card className={claims.length === 0 ? 'opacity-60' : ''}>
          <h2 className="text-lg font-semibold text-text">2. Review normalized claim</h2>
          <p className="mt-1 text-sm text-text-muted">
            The rule engine runs on this immutable envelope. Check IDs, policy, and warnings before
            validating.
          </p>

          {claims.length === 0 ? (
            <p className="mt-6 text-sm text-text-faint">Upload a claim in step 1 to continue.</p>
          ) : (
            <div className="mt-6 space-y-4">
              {claims.length > 1 && (
                <label className="block text-sm">
                  <span className="font-medium text-text">Select claim</span>
                  <select
                    value={selectedIdx}
                    onChange={(e) => {
                      setSelectedIdx(Number(e.target.value));
                      setValidation(null);
                      setPolicyPreview(null);
                    }}
                    className="mt-2 block w-full max-w-md rounded-2xl border border-border bg-surface px-4 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  >
                    {claims.map((c, i) => (
                      <option key={i} value={i}>
                        {String(c.envelope.claim_id)} ({c.source})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {selected && (
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="rounded-2xl bg-surface-muted p-4">
                    <p className="text-xs text-text-muted">Claim ID</p>
                    <p className="mt-1 font-mono text-sm font-semibold">
                      {String(selected.envelope.claim_id)}
                    </p>
                  </div>
                  <div className="rounded-2xl bg-surface-muted p-4">
                    <p className="text-xs text-text-muted">Source</p>
                    <p className="mt-1 text-sm font-semibold">{selected.source}</p>
                  </div>
                  <div className="rounded-2xl bg-surface-muted p-4">
                    <p className="text-xs text-text-muted">Policy</p>
                    <p className="mt-1 font-mono text-sm font-semibold">
                      {String(selected.envelope.policy_id ?? '-')}
                    </p>
                  </div>
                </div>
              )}

              {selected && selected.ingestion_warnings.length > 0 && (
                <details className="rounded-2xl border border-medium/30 bg-medium/5 px-4 py-3">
                  <summary className="cursor-pointer text-sm font-medium text-high">
                    Ingestion warnings ({selected.ingestion_warnings.length})
                  </summary>
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-text-muted">
                    {selected.ingestion_warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}

              <details className="rounded-2xl border border-border bg-surface-muted/30">
                <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-text">
                  View full envelope JSON
                </summary>
                <pre className="max-h-64 overflow-auto border-t border-border px-4 py-3 font-mono text-[11px] text-text-muted scrollbar-subtle">
                  {envelope ? JSON.stringify(envelope, null, 2) : '-'}
                </pre>
              </details>

              {envelope && (
                <DocumentPanel
                  key={`${selectedIdx}-${String(envelope.claim_id)}`}
                  envelope={envelope}
                  onAttach={onAttach}
                />
              )}
            </div>
          )}
        </Card>

        {/* Step 3: Validate */}
        <Card className={!envelope ? 'opacity-60' : ''}>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-text">3. Run payer rules</h2>
              <p className="mt-1 text-sm text-text-muted">
                Executes R001–R015 against the envelope and records an auditable run (hash + policy).
              </p>
            </div>
            <PrimaryButton onClick={onValidate} disabled={!envelope || !!busy}>
              {validation ? 'Run again' : 'Run validation'}
            </PrimaryButton>
          </div>

          <label className="mt-4 flex items-center gap-2 text-sm text-text-muted">
            <input
              type="checkbox"
              checked={useStreaming}
              onChange={(e) => setUseStreaming(e.target.checked)}
              className="rounded border-border"
            />
            Stream rule results over WebSocket (real-time progress)
          </label>
          {busy && useStreaming && (
            <p className="mt-2 text-xs text-primary">
              Rules completed: {streamRulesDone} / 15
            </p>
          )}

          {rules && rules.length > 0 && (
            <p className="mt-4 text-xs text-text-faint">
              {rules.length} rules loaded from catalog.{' '}
              <button
                type="button"
                className="font-medium text-primary hover:underline"
                onClick={() => {
                  const el = document.getElementById('rule-catalog-panel');
                  el?.scrollIntoView({ behavior: 'smooth' });
                }}
              >
                view rule list
              </button>
            </p>
          )}
        </Card>

        {/* Step 4: Results */}
        <div ref={resultsRef}>
          <Card className={!validation ? 'opacity-60' : ''}>
            <h2 className="text-lg font-semibold text-text">4. Results &amp; next steps</h2>
            {!validation ? (
              <p className="mt-4 text-sm text-text-faint">
                Run validation in step 3 to see rule outcomes here.
              </p>
            ) : (
              <div className="mt-6 space-y-6">
                {displayState && (
                  <div
                    className={`rounded-2xl border px-5 py-4 ${DISPLAY_STATE[displayState].bannerClass}`}
                    role="status"
                  >
                    <p className="text-sm font-semibold">
                      {DISPLAY_STATE[displayState].outcomeLabel}
                    </p>
                    <p className="mt-1 text-sm opacity-90">
                      {displayStateBanner(displayState, failCount, humanReviewCount)}
                    </p>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <StatCard
                    label="Needs attention"
                    value={needsAttention}
                    sub="FAIL + ambiguous rules"
                  />
                  <StatCard label="Passed" value={passCount} />
                  <StatCard label="Duration" value={`${validation.run.duration_ms} ms`} />
                  {displayState && (
                    <StatCard
                      label="Outcome"
                      value={DISPLAY_STATE[displayState].outcomeLabel}
                      sub={DISPLAY_STATE[displayState].outcomeSub}
                    />
                  )}
                </div>

                <div className="rounded-2xl bg-surface-muted px-4 py-3 text-xs text-text-muted">
                  <span className="font-medium text-text">Audit trail:</span> run{' '}
                  <code className="font-mono">{validation.run.run_id}</code> · input hash{' '}
                  <code className="font-mono">{validation.run.input_hash.slice(0, 16)}…</code>
                </div>

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div
                    className="inline-flex flex-wrap items-center gap-0.5 rounded-2xl bg-surface-muted p-1"
                    role="group"
                    aria-label="Filter results"
                  >
                    <button
                      type="button"
                      onClick={() => setResultFilter('issues')}
                      className={`rounded-xl px-3.5 py-1.5 text-sm font-medium transition-colors ${
                        resultFilter === 'issues'
                          ? 'bg-primary text-on-primary'
                          : 'text-text-muted hover:bg-surface hover:text-text'
                      }`}
                    >
                      Issues only
                    </button>
                    <button
                      type="button"
                      onClick={() => setResultFilter('all')}
                      className={`rounded-xl px-3.5 py-1.5 text-sm font-medium transition-colors ${
                        resultFilter === 'all'
                          ? 'bg-primary text-on-primary'
                          : 'text-text-muted hover:bg-surface hover:text-text'
                      }`}
                    >
                      All rules
                    </button>
                  </div>
                  {counts && (
                    <span className="text-sm text-text-muted">
                      {Object.entries(counts)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(' · ')}
                    </span>
                  )}
                </div>

                <div className="overflow-hidden rounded-2xl border border-border">
                  {filteredResults.length === 0 ? (
                    <div className="px-6 py-12 text-center">
                      <p className="font-semibold text-success">No open issues</p>
                      <p className="mt-1 text-sm text-text-muted">
                        All evaluated rules passed or were not applicable.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto scrollbar-subtle">
                      <table className="min-w-[640px] w-full text-left text-sm">
                        <thead>
                          <tr className="bg-surface-muted text-xs font-medium text-text-faint">
                            <th className="px-5 py-3">Rule</th>
                            <th className="px-5 py-3">Status</th>
                            <th className="px-5 py-3">Severity</th>
                            <th className="px-5 py-3">Explanation</th>
                            <th className="px-5 py-3">Evidence</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredResults.map((r) => (
                            <tr
                              key={r.rule_id}
                              className="border-t border-border transition-colors hover:bg-primary-subtle/50"
                            >
                              <td className="px-5 py-4">
                                <p className="font-medium">{r.rule_id}</p>
                                {ruleTitleById.get(r.rule_id) && (
                                  <p className="mt-0.5 text-xs text-text-muted">
                                    {ruleTitleById.get(r.rule_id)}
                                  </p>
                                )}
                              </td>
                              <td className="px-5 py-4">
                                <div className="flex flex-col gap-2">
                                  <RuleStatusBadge status={r.status} />
                                  {isAmbiguousRuleResult(r) && (
                                    <span
                                      className="inline-flex w-fit items-center rounded-pill bg-high/15 px-3 py-1 text-xs font-semibold text-high"
                                    >
                                      Human review
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-5 py-4 text-xs capitalize text-text-muted">{r.severity}</td>
                              <td className="max-w-md px-5 py-4 text-text-muted">
                                <p>{r.explanation}</p>
                                {r.corrective_action && (
                                  <p className="mt-2 text-xs text-text-faint">
                                    <span className="font-medium text-text">Fix:</span>{' '}
                                    {r.corrective_action}
                                  </p>
                                )}
                              </td>
                              <td className="max-w-xs px-5 py-4 font-mono text-[10px] text-text-faint">
                                {r.evidence && r.evidence.length > 0 ? (
                                  <details>
                                    <summary className="cursor-pointer text-primary">
                                      {r.evidence.length} path(s)
                                    </summary>
                                    <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap scrollbar-subtle">
                                      {JSON.stringify(r.evidence, null, 2)}
                                    </pre>
                                  </details>
                                ) : (
                                  '—'
                                )}
                                {r.confidence != null && (
                                  <p className="mt-1 text-text-muted">
                                    conf: {(r.confidence * 100).toFixed(0)}%
                                  </p>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {routing?.escalation_required && (
                  <p className="mt-4 text-sm">
                    <a href="#human-review" className="font-medium text-primary hover:underline">
                      Jump to human review queue ↓
                    </a>
                  </p>
                )}
                {policyPreview && (
                  <details className="rounded-2xl border border-border">
                    <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
                      Resolved policy JSON
                    </summary>
                    <pre className="max-h-48 overflow-auto border-t border-border px-4 py-3 font-mono text-[11px] scrollbar-subtle">
                      {policyPreview}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </Card>
        </div>

        <HumanReviewPanel
          routing={routing}
          resultsByRule={resultsByRule}
          onDecisionRecorded={() => setAuditRefresh((n) => n + 1)}
        />

        <AuditTrailPanel
          claimId={validation?.claim_id ?? (envelope ? String(envelope.claim_id) : null)}
          refreshToken={auditRefresh}
        />

        <Card className="border-primary/20 bg-surface-muted/50">
          <h2 className="text-sm font-semibold text-text">Demo shortcuts for the jury</h2>
          <ul className="mt-2 space-y-1 text-sm text-text-muted">
            <li>
              <Link href="/audit" className="font-medium text-primary hover:underline">
                Audit &amp; active-learning export
              </Link>{' '}
              — verify hash chain, download reviewer overrides (JSON/CSV).
            </li>
            <li>
              <Link href="/findings" className="font-medium text-primary hover:underline">
                AI findings dashboard
              </Link>{' '}
              — JWT sign-in, seeded rule findings, optional Ollama explanations.
            </li>
            <li>
              <Link href="/evaluation" className="font-medium text-primary hover:underline">
                Benchmark metrics
              </Link>{' '}
              — Phase 2 evaluation splits (F1, latency).
            </li>
          </ul>
        </Card>

        {/* Rule catalog reference */}
        <div id="rule-catalog-panel">
        <Card>
          <h2 className="font-semibold text-text">Rule catalog (reference)</h2>
          <p className="mt-1 text-sm text-text-muted">
            What each payer rule checks, loaded automatically from the API.
          </p>
          {!rules ? (
            <p className="mt-4 text-sm text-text-faint">Loading catalog…</p>
          ) : (
            <ul className="mt-4 max-h-48 space-y-2 overflow-auto text-sm scrollbar-subtle">
              {rules.map((r) => (
                <li
                  key={r.rule_id}
                  className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-muted px-3 py-2"
                >
                  <span className="font-mono font-medium">{r.rule_id}</span>
                  <span className="text-text-muted">{r.title}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        </div>
      </div>
    </main>
  );
}
