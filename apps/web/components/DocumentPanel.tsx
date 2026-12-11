'use client';

import { useState } from 'react';
import {
  askDocument,
  confirmDocument,
  FIELD_LABELS,
  FIELD_NAMES,
  readDocument,
  type Attachment,
  type DocumentAnswer,
  type DocumentReading,
  type FieldName,
  type FieldSuggestion,
} from '../lib/document-api';

const EMPTY: Record<FieldName, string> = {
  type: '',
  patient_id: '',
  service_code: '',
  service_date: '',
  document_status: '',
};

const INPUT =
  'mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20';
const BUTTON =
  'inline-flex items-center justify-center rounded-2xl bg-primary px-5 py-2.5 text-sm font-medium text-on-primary shadow-float transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50';

function message(err: unknown) {
  return err instanceof Error ? err.message : 'Something went wrong';
}

function Source({ field }: { field: FieldSuggestion }) {
  const c = field.citation;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-text-muted">
      {field.note && <p className="font-medium text-text">⚠ {field.note}</p>}
      {c && (
        <p className="break-words">
          Page {c.page}, line {c.line}: “{c.quote}”
          {field.ocr_score !== null && ` · scan read at ${Math.round(field.ocr_score * 100)}%`}
        </p>
      )}
    </div>
  );
}

/** Reads a PDF or scan and suggests an attachment. Nothing reaches the claim until a person confirms it. */
export function DocumentPanel({
  envelope,
  onAttach,
}: {
  envelope: Record<string, unknown>;
  onAttach: (attachment: Attachment) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState<DocumentReading | null>(null);
  const [values, setValues] = useState(EMPTY);
  const [question, setQuestion] = useState('');
  const [draftAnswer, setDraftAnswer] = useState(false);
  const [answer, setAnswer] = useState<DocumentAnswer | null>(null);
  const [busy, setBusy] = useState<'read' | 'confirm' | 'ask' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  const attached = Array.isArray(envelope.attachments) ? envelope.attachments.length : 0;
  const complete = FIELD_NAMES.every((f) => values[f].trim());
  const otherPatient =
    !!values.patient_id && !!envelope.patient_id && values.patient_id.trim() !== String(envelope.patient_id);

  async function run(kind: 'read' | 'confirm' | 'ask', work: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    setFile(picked);
    setReading(null);
    setAnswer(null);
    setAdded(null);
    void run('read', async () => {
      const result = await readDocument(picked, envelope);
      setReading(result);
      setValues(
        Object.fromEntries(FIELD_NAMES.map((f) => [f, result.fields[f].value ?? ''])) as Record<FieldName, string>,
      );
    });
  }

  const confirm = () =>
    run('confirm', async () => {
      const trimmed = Object.fromEntries(FIELD_NAMES.map((f) => [f, values[f].trim()])) as typeof values;
      const { attachment } = await confirmDocument(String(envelope.claim_id), reading!.document.sha256, trimmed);
      onAttach(attachment);
      setAdded(attachment.attachment_id);
    });

  const ask = (e: React.FormEvent) => {
    e.preventDefault();
    setAnswer(null);
    void run('ask', async () => setAnswer(await askDocument(file!, question.trim(), draftAnswer)));
  };

  return (
    <section className="rounded-2xl border border-border p-4" aria-labelledby="document-panel-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 id="document-panel-title" className="text-sm font-semibold text-text">
            Supporting documents <span className="font-normal text-text-muted">({attached} on this claim)</span>
          </h3>
          <p className="mt-1 text-sm text-text-muted">
            Add a PDF, PNG or JPEG (max 5 MB, 10 pages). It is read on the ClaimGuard server, scans included. You check
            the details before anything is added to the claim.
          </p>
        </div>
        <label
          className={`shrink-0 cursor-pointer rounded-2xl bg-primary-subtle px-4 py-2.5 text-sm font-medium text-text focus-within:ring-2 focus-within:ring-primary ${busy ? 'pointer-events-none opacity-50' : ''}`}
        >
          {reading ? 'Read another' : 'Choose document'}
          <input
            type="file"
            accept=".pdf,.png,.jpg,.jpeg"
            onChange={onFile}
            disabled={!!busy}
            className="sr-only"
            id="document-file-input"
          />
        </label>
      </div>

      {busy === 'read' && (
        <p role="status" className="mt-4 text-sm text-text-muted">
          Reading {file?.name}… scans take a few seconds per page.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 rounded-xl bg-critical/10 px-4 py-3 text-sm text-text">
          {error}
        </p>
      )}

      {reading && (
        <div className="mt-5 space-y-5">
          <p className="text-sm text-text">
            <strong className="break-all font-medium">{file?.name}</strong>{' '}
            <span className="text-text-muted">
              · {reading.document.pages} page{reading.document.pages === 1 ? '' : 's'} ·{' '}
              {reading.document.ocr_pages.length
                ? `scanned, read with OCR (page ${reading.document.ocr_pages.join(', ')})`
                : 'text read directly'}
            </span>
          </p>

          {reading.ignored_instructions.length > 0 && (
            <div className="rounded-xl border border-high/40 bg-high/10 px-4 py-3 text-sm text-text">
              <p className="font-medium">This document contains text that tries to give instructions. It was ignored.</p>
              {reading.ignored_instructions.map((i) => (
                <p key={`${i.page}-${i.line}`} className="mt-1 text-xs">
                  Page {i.page}, line {i.line}: “{i.quote}”
                </p>
              ))}
            </div>
          )}

          {reading.comparison?.problems.map((p) => (
            <p key={p} className="rounded-xl border border-high/40 bg-high/10 px-4 py-3 text-sm text-text">
              {p}
            </p>
          ))}
          {reading.comparison && reading.comparison.matched_line_ids.length > 0 && (
            <p className="rounded-xl bg-success/10 px-4 py-3 text-sm text-text">
              Matches what line {reading.comparison.matched_line_ids.join(', ')} needs
              {values.document_status === 'draft' ? ', but the document is still a draft.' : '.'}
            </p>
          )}
          {reading.comparison?.required.length === 0 && (
            <p className="text-sm text-text-muted">This claim’s policy does not require a document for its services.</p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {FIELD_NAMES.map((name) => {
              const set = (v: string) => {
                setValues((old) => ({ ...old, [name]: v }));
                setAdded(null);
              };
              const options =
                name === 'type' ? reading.document_types : name === 'document_status' ? ['final', 'draft'] : null;
              return (
                <div key={name}>
                  <label className="block text-sm font-medium text-text">
                    {FIELD_LABELS[name]}
                    {options ? (
                      <select className={INPUT} value={values[name]} onChange={(e) => set(e.target.value)}>
                        <option value="">Choose…</option>
                        {options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className={INPUT}
                        type={name === 'service_date' ? 'date' : 'text'}
                        value={values[name]}
                        onChange={(e) => set(e.target.value)}
                      />
                    )}
                  </label>
                  <Source field={reading.fields[name]} />
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={BUTTON} disabled={!complete || !!busy || !!added} onClick={confirm}>
              {busy === 'confirm' ? 'Adding…' : otherPatient ? 'Add anyway' : 'Confirm and add to claim'}
            </button>
            {!complete && <span className="text-sm text-text-muted">Fill in the empty fields to continue.</span>}
            {added && (
              <span role="status" className="text-sm font-medium text-text">
                ✓ Added as {added}. Run the rules in step 3.
              </span>
            )}
          </div>

          <form onSubmit={ask} className="border-t border-border pt-4">
            <label className="block text-sm font-medium text-text">
              Ask about this document
              <input
                className={INPUT}
                value={question}
                maxLength={300}
                placeholder="How long did the session last?"
                onChange={(e) => setQuestion(e.target.value)}
              />
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <button type="submit" className={BUTTON} disabled={question.trim().length < 3 || !!busy}>
                {busy === 'ask' ? 'Searching…' : 'Find passages'}
              </button>
              <label className="flex items-center gap-2 text-sm text-text-muted">
                <input type="checkbox" checked={draftAnswer} onChange={(e) => setDraftAnswer(e.target.checked)} />
                Also draft an answer with the local model (slower)
              </label>
            </div>
          </form>

          {answer && (
            <div className="space-y-3 text-sm" role="status">
              {answer.answer && (
                <div className="rounded-xl bg-primary-subtle px-4 py-3 text-text">
                  <p>{answer.answer.text}</p>
                  <p className="mt-1 text-xs text-text-muted">
                    Drafted by {answer.answer.model} from {answer.answer.passage}: “{answer.answer.quote}”. The quote is in
                    the document, but check that it really answers your question.
                  </p>
                </div>
              )}
              {answer.answer_note && <p className="text-text-muted">{answer.answer_note}</p>}
              {answer.passages.length === 0 && <p className="text-text">Nothing in this document matches that question.</p>}
              {answer.passages.map((p) => (
                <figure key={p.id} className="rounded-xl bg-surface-muted px-4 py-3">
                  <figcaption className="text-xs text-text-muted">
                    {p.id} · page {p.page}, lines {p.first_line}–{p.last_line}
                  </figcaption>
                  <blockquote className="mt-1 whitespace-pre-wrap break-words text-text">{p.text}</blockquote>
                </figure>
              ))}
              {answer.passages.length > 0 && <p className="text-xs text-text-muted">Found by {answer.method}.</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
