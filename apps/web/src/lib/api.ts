import {
  AdmissionInquirySchema,
  AdmissionsKpisSchema,
  EnrollInquiryResponseSchema,
  FeeReceiptRowSchema,
  FeeSummarySchema,
  ReceiptInspectorResponseSchema,
  ReverseJournalResponseSchema,
  ShellContextSchema,
  Student360DetailSchema,
  StudentsDirectoryResponseSchema,
  TcWaiverApprovalSchema,
  type AdmissionInquiry,
  type AdmissionsKpis,
  type ApproveTcWaiverInput,
  type CreateInquiryInput,
  type EnrollInquiryInput,
  type EnrollInquiryResponse,
  type FeeReceiptRow,
  type FeeSummary,
  type IssueTcInput,
  type ReceiptInspectorResponse,
  type RequestTcWaiverInput,
  type ReverseJournalInput,
  type ReverseJournalResponse,
  type SettlementStatus,
  type ShellContext,
  type Student360Detail,
  type StudentsDirectoryResponse,
  type TcWaiverApproval,
  type UpdateInquiryStageInput,
} from '@k12-erp/contracts';

interface Parser<T> {
  parse: (data: unknown) => T;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiAuthContext {
  baseUrl?: string;
  token?: string | null;
  tenantId?: string | null;
  campusId?: string | null;
}

const DEFAULT_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

async function apiFetch<T>(
  path: string,
  parser: Parser<T>,
  ctx: ApiAuthContext,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Content-Type', 'application/json');
  if (ctx.token) headers.set('Authorization', `Bearer ${ctx.token}`);
  if (ctx.tenantId) headers.set('X-Tenant-Id', ctx.tenantId);
  if (ctx.campusId) headers.set('X-Campus-Id', ctx.campusId);

  const res = await fetch(`${ctx.baseUrl ?? DEFAULT_BASE_URL}${path}`, {
    ...init,
    headers,
    cache: 'no-store',
  });

  if (!res.ok) {
    let body: { message?: string | string[] } | null = null;
    try {
      body = (await res.json()) as { message?: string | string[] };
    } catch {
      // non-JSON error
    }
    const msg = Array.isArray(body?.message)
      ? body.message.join('; ')
      : body?.message ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, body);
  }

  const json: unknown = await res.json();
  return parser.parse(json);
}

const InquiriesListParser: Parser<{ items: AdmissionInquiry[] }> = {
  parse: (raw: unknown) => {
    const obj = raw as { items?: unknown[] };
    return { items: AdmissionInquirySchema.array().parse(obj?.items ?? []) };
  },
};

const IssueTcResultParser: Parser<{ tcNo: string; status: 'ISSUED'; issuedAt: string }> = {
  parse: (raw: unknown) => raw as { tcNo: string; status: 'ISSUED'; issuedAt: string },
};

export function fetchShellContext(ctx: ApiAuthContext): Promise<ShellContext> {
  return apiFetch('/v1/context', ShellContextSchema, ctx);
}

export function fetchAdmissionsKpis(
  ctx: ApiAuthContext,
  academicYearId?: string | null,
): Promise<AdmissionsKpis> {
  const qs = academicYearId ? `?academicYearId=${encodeURIComponent(academicYearId)}` : '';
  return apiFetch(`/v1/admissions/kpis${qs}`, AdmissionsKpisSchema, ctx);
}

export function fetchAdmissionsInquiries(
  ctx: ApiAuthContext,
  params: { academicYearId?: string | null; search?: string },
): Promise<{ items: AdmissionInquiry[] }> {
  const q = new URLSearchParams();
  if (params.academicYearId) q.set('academicYearId', params.academicYearId);
  if (params.search?.trim()) q.set('search', params.search.trim());
  const qs = q.toString() ? `?${q.toString()}` : '';
  return apiFetch(`/v1/admissions/inquiries${qs}`, InquiriesListParser, ctx);
}

export function createInquiry(
  ctx: ApiAuthContext,
  input: CreateInquiryInput,
): Promise<AdmissionInquiry> {
  return apiFetch('/v1/admissions/inquiries', AdmissionInquirySchema, ctx, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateInquiryStage(
  ctx: ApiAuthContext,
  inquiryId: string,
  input: UpdateInquiryStageInput,
): Promise<AdmissionInquiry> {
  return apiFetch(`/v1/admissions/inquiries/${inquiryId}/stage`, AdmissionInquirySchema, ctx, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function enrollInquiry(
  ctx: ApiAuthContext,
  inquiryId: string,
  input: EnrollInquiryInput,
): Promise<EnrollInquiryResponse> {
  return apiFetch(`/v1/admissions/inquiries/${inquiryId}/enroll`, EnrollInquiryResponseSchema, ctx, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function fetchStudentsDirectory(
  ctx: ApiAuthContext,
  params: { tab?: 'tc' | 'active' | 'all'; search?: string },
): Promise<StudentsDirectoryResponse> {
  const q = new URLSearchParams();
  if (params.tab) q.set('tab', params.tab);
  if (params.search?.trim()) q.set('search', params.search.trim());
  const qs = q.toString() ? `?${q.toString()}` : '';
  return apiFetch(`/v1/students${qs}`, StudentsDirectoryResponseSchema, ctx);
}

export function fetchStudent360(
  ctx: ApiAuthContext,
  studentId: string,
): Promise<Student360Detail> {
  return apiFetch(`/v1/students/${studentId}`, Student360DetailSchema, ctx);
}

export function requestTcWaiver(
  ctx: ApiAuthContext,
  studentId: string,
  input: RequestTcWaiverInput,
): Promise<TcWaiverApproval> {
  return apiFetch(`/v1/students/${studentId}/tc-waivers`, TcWaiverApprovalSchema, ctx, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function reviewTcWaiver(
  ctx: ApiAuthContext,
  studentId: string,
  waiverId: string,
  input: ApproveTcWaiverInput,
): Promise<TcWaiverApproval> {
  return apiFetch(
    `/v1/students/${studentId}/tc-waivers/${waiverId}/review`,
    TcWaiverApprovalSchema,
    ctx,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function issueStudentTc(
  ctx: ApiAuthContext,
  studentId: string,
  input: IssueTcInput,
): Promise<{ tcNo: string; status: 'ISSUED'; issuedAt: string }> {
  return apiFetch(`/v1/students/${studentId}/tc-issue`, IssueTcResultParser, ctx, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

const FeeReceiptsListParser: Parser<{ items: FeeReceiptRow[] }> = {
  parse: (raw: unknown) => {
    const obj = raw as { items?: unknown[] };
    return { items: FeeReceiptRowSchema.array().parse(obj?.items ?? []) };
  },
};

const ReevaluateResultParser: Parser<{ status: string; message: string }> = {
  parse: (raw: unknown) => raw as { status: string; message: string },
};

export function fetchFeeSummary(ctx: ApiAuthContext): Promise<FeeSummary> {
  return apiFetch('/v1/fees/summary', FeeSummarySchema, ctx);
}

export function fetchFeeReceipts(
  ctx: ApiAuthContext,
  params: { status?: SettlementStatus | 'ALL'; search?: string },
): Promise<{ items: FeeReceiptRow[] }> {
  const q = new URLSearchParams();
  if (params.status && params.status !== 'ALL') q.set('status', params.status);
  if (params.search?.trim()) q.set('search', params.search.trim());
  const qs = q.toString() ? `?${q.toString()}` : '';
  return apiFetch(`/v1/fees/receipts${qs}`, FeeReceiptsListParser, ctx);
}

export function fetchReceiptInspector(
  ctx: ApiAuthContext,
  receiptId: string,
): Promise<ReceiptInspectorResponse> {
  return apiFetch(`/v1/fees/receipts/${receiptId}/inspector`, ReceiptInspectorResponseSchema, ctx);
}

export function reverseLedgerJournal(
  ctx: ApiAuthContext,
  journalId: string,
  input: ReverseJournalInput,
): Promise<ReverseJournalResponse> {
  return apiFetch(`/v1/fees/journals/${journalId}/reverse`, ReverseJournalResponseSchema, ctx, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function reevaluateSuspenseWebhook(
  ctx: ApiAuthContext,
  webhookId: string,
): Promise<{ status: string; message: string }> {
  return apiFetch(`/v1/fees/webhooks/${webhookId}/reevaluate`, ReevaluateResultParser, ctx, {
    method: 'POST',
  });
}
