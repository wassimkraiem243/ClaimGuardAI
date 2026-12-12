// Supporting documents: read a PDF or scan, ask about it, confirm it as a claim attachment.

const API_KEY = process.env.NEXT_PUBLIC_API_KEY ?? 'dev-local-key';

export const FIELD_LABELS = {
  type: 'Document type',
  patient_id: 'Patient ID',
  service_code: 'Service code',
  service_date: 'Service date',
  document_status: 'Status',
} as const;

export type FieldName = keyof typeof FIELD_LABELS;
export const FIELD_NAMES = Object.keys(FIELD_LABELS) as FieldName[];

export type FieldSuggestion = {
  value: string | null;
  state: 'found' | 'check' | 'ambiguous' | 'missing';
  note: string;
  candidates: string[];
  ocr_score: number | null;
  citation: { page: number; line: number; quote: string; source: 'text' | 'ocr' } | null;
};

export type DocumentReading = {
  document: { sha256: string; kind: string; pages: number; ocr_pages: number[]; lines: number };
  fields: Record<FieldName, FieldSuggestion>;
  document_types: string[];
  comparison: {
    required: { line_id: string; service_code: string; service_date: string; type: string }[];
    matched_line_ids: string[];
    problems: string[];
  } | null;
  ignored_instructions: { page: number; line: number; quote: string }[];
};

export type DocumentAnswer = {
  method: string;
  answer: { text: string; quote: string; passage: string; model: string } | null;
  answer_note: string | null;
  passages: { id: string; page: number; first_line: number; last_line: number; text: string }[];
};

export type Attachment = Record<FieldName, string> & { attachment_id: string; text: string };

async function post<T>(path: string, body: FormData | object): Promise<T> {
  const isForm = body instanceof FormData;
  const response = await fetch(`/api/v1/documents/${path}`, {
    method: 'POST',
    headers: { 'x-api-key': API_KEY, ...(isForm ? {} : { 'content-type': 'application/json' }) },
    body: isForm ? body : JSON.stringify(body),
  });
  if (response.ok) return response.json() as Promise<T>;
  const detail = await response
    .json()
    .then((b: { detail?: unknown }) => b.detail)
    .catch(() => null);
  if (typeof detail === 'string') throw new Error(detail);
  if (Array.isArray(detail))
    throw new Error(
      detail.map((d: { loc?: unknown[]; msg?: string }) => `${d.loc?.at(-1) ?? 'value'}: ${d.msg}`).join('; '),
    );
  throw new Error(`The document service did not answer (${response.status})`);
}

export function readDocument(file: File, claim: Record<string, unknown>) {
  const form = new FormData();
  form.append('file', file);
  form.append('claim', JSON.stringify(claim));
  return post<DocumentReading>('read', form);
}

export function askDocument(file: File, question: string, draftAnswer: boolean) {
  const form = new FormData();
  form.append('file', file);
  form.append('question', question);
  form.append('draft_answer', String(draftAnswer));
  return post<DocumentAnswer>('ask', form);
}

export function confirmDocument(claimId: string, sha256: string, values: Record<FieldName, string>) {
  return post<{ attachment: Attachment; fields_entered_by_person: FieldName[] }>('confirm', {
    claim_id: claimId,
    document_sha256: sha256,
    ...values,
  });
}
