# Architecture Blueprint — Unified K-12 School ERP & HRMS

## 1. System Topology
- **Monorepo:** `pnpm` + Turborepo.
- **Backend API:** NestJS modular monolith (TypeScript) with strict module boundaries, OpenAPI/Zod contracts, and Postgres `FOR UPDATE SKIP LOCKED` outbox workers (Redis/BullMQ deferred until Phase 2+ unless rate-limiting/hot caching demands it).
- **Data Foundation:** Supabase (PostgreSQL + Row-Level Security + private Storage buckets with signed URLs + Supavisor pooling), hosted in **`ap-south-1` (Mumbai)** for Indian DPDP data residency and low latency. Raw SQL Supabase migrations + pgTAP RLS tests are the source of truth; typed DB access via `supabase gen types` + Kysely or SQL-first repositories.
  - **Transaction pool (`6543`):** stateless API/edge traffic (prepared statements disabled where required).
  - **Session/direct pool (`5432`):** migrations, pgTAP tests, and dedicated worker connections needing session-level settings.
- **Frontends:**
  - Admin & Trust Leadership Web: Next.js App Router (1440px desktop-first).
  - Teacher & Parent Companion: Expo (iOS/Android) + PWA offline-capable flows (390px mobile-first).
- **Notifications (Phase 1):** SMS (DLT-registered) + FCM push; WhatsApp Cloud API once templates are verified.
- **Edge & Adapters (Phase 2/3):** EMQX/Mosquitto MQTT broker + vendor-agnostic adapters for RFID/biometric push terminals, AIS-140/GPS bus telemetry, and campus TallyPrime XML bridges.

## 2. Tenancy, Shared Identifiers & Data Ownership
- **Tenant vs. Campus Hierarchy:**
  - 1 Trust/Society (or standalone school) = 1 `tenant_id`.
  - `campuses(id, tenant_id, code, name, tally_company_name, timezone, state_code)`.
  - Campus-scoped tables (`students`, `staff`, `fee_invoices`, `attendance_logs`, `timetable_slots`, etc.) carry both `tenant_id` and `campus_id`.
- **Dual-Calendar Model:**
  - `academic_years`: promotion, terms, fee schedules, 9- vs. 12-month contract periods.
  - `financial_year` (`YYYY-YY`, Apr–Mar): statutory/tax ledgers, receipt series, and `statutory_rule_versions(jurisdiction_state, rule_code, effective_from, config_jsonb)`.
- **Core Keys & Money Precision:**
  - UUIDv7/v4 primary keys + human-readable business codes; shared keys: `tenant_id`, `campus_id`, `academic_year_id`, `financial_year`, `student_id`, `staff_id`, `idempotency_key`.
  - All monetary amounts stored and transmitted as **integer minor units (`bigint` paise)**; format to INR only in the UI.
- **Starter Chart of Accounts & Receipt Series:**
  - CoA codes: `1110_BANK_OPERATING`, `1120_PG_CLEARING`, `1210_STUDENT_RECEIVABLE`, `2150_FEE_ADVANCE`, `2210_PAYROLL_PAYABLE`, `4010_TUITION_REVENUE`, `5100_STAFF_WAGES`, `9999_SUSPENSE_UNMAPPED`.
  - Per-tenant, per-campus, per-FY gapless receipt numbering: `{CAMPUS_CODE}/{FY}/RCT/{SEQ}`.
- **Ownership Rules:**
  - Admissions & SIS own `students` and enrollment/TC lifecycle.
  - HRMS owns `staff`, credentials, split-shift rosters, leave balances, CPD logs, and payroll runs.
  - Academic Governance owns `academic_years`, term boundaries, and timetable grids.
  - Treasury owns append-only `ledger_journals` and `ledger_entries`. `ledger_journals` supports `DRAFT` -> `POSTED` (or direct `POSTED` insert for automated gateway/payroll postings). Once `status = 'POSTED'`, DB triggers block `UPDATE`/`DELETE` on the journal and its `ledger_entries`; corrections must insert a reversing journal referencing `reverses_journal_id` (derived `REVERSED` view/state without mutating the original posted row).
- **Privacy & DPDP (Phase 1):** Do not store raw Aadhaar numbers in Phase 1 (tokenized/redacted references only, with explicit guardian/staff consent logs).

## 3. Cross-Module Event Contracts (Transactional Outbox)
Write domain state changes and `outbox_events` rows in the **same PostgreSQL transaction**. In Phase 1, emit canonical events with no-op / audit-logged feature-flagged consumers for Phase 2/3 integrations (TallyPrime, RFID print, substitution workers):
- `admissions.student.enrolled` -> initializes SIS profile, fee installment schedule, parent portal invite (+ Phase 2/3: RFID ID print queue).
- `staff.leave.approved` -> records leave impact (+ Phase 2/3: flags timetable periods as `UNSTAFFED`, alerts Academic Coordinator, feeds substitute pool).
- `timetable.substitution.assigned` *(Phase 2/3)* -> queues extra coverage allowance (or LOP calculation on unapproved absence) for payroll lock.
- `payments.settlement.succeeded` -> posts double-entry fee journal (idempotent by gateway event ID) (+ Phase 2/3: enqueues TallyPrime XML sync).

## 4. Auth, RBAC & Tenant Resolution
- Supabase Auth issues user JWTs (`sub` = `user_id`).
- Multi-campus access lives in `tenant_memberships(tenant_id, user_id, role_code, status, campus_ids uuid[])`, where empty/`NULL` `campus_ids` grants access to all campuses in the trust (e.g., HQ/CFO).
- Canonical `role_code` set: `TRUST_CFO`, `CAMPUS_PRINCIPAL`, `ACADEMIC_COORDINATOR`, `BURSAR`, `HR_ADMIN`, `TEACHER`, `STAFF_ESS`, `GATE_SECURITY`, `PARENT`, `STUDENT`, `SYSTEM_ADMIN`.
- Client apps use anon/user JWTs for scoped reads and signed Storage URLs; NestJS validates `X-Tenant-Id` and optional `X-Campus-Id` against active memberships and performs all ledger, payroll, and privileged mutations server-side.
- **Audit Separation:**
  - `audit_logs` (`tenant_id NOT NULL`): domain mutations and denied intra-tenant RBAC checks (recording caller's active `tenant_id`).
  - `security_audit_events(id, actor_user_id, claimed_tenant_id, resource_type, resource_id, reason, client_ip, created_at)`: cross-tenant probes and auth failures (never fabricate a target `tenant_id` or leak another tenant's existence).
- **Maker-Checker Dual Approval (distinct `user_id` required for maker vs. checker):**
  - Fee waivers / concessions: Maker `BURSAR` -> Checker `CAMPUS_PRINCIPAL` (or `TRUST_CFO` above threshold).
  - TC / F&F clearance overrides: Maker `HR_ADMIN` / `ACADEMIC_COORDINATOR` -> Checker `CAMPUS_PRINCIPAL`.
  - Payroll lock & disbursement: Maker `HR_ADMIN` -> Checker `TRUST_CFO` (or `CAMPUS_PRINCIPAL` for single-school tenant).
- **Step-Up Re-Auth:** Supabase MFA (`AAL2` / TOTP) when enrolled, falling back to a fresh re-auth `iat` check (≤ 5 minutes) via a dedicated step-up endpoint for checker approvals and salary/bank edits.

## 5. Open Spikes (Before Production Payroll & Phase 2/3 Hardware Sign-Off)
- CA verification of live Karnataka PT, TDS, EPF, and ESIC slab rows before real payroll runs.
- Live TallyPrime company mapping (`campuses.tally_company_name`) and XML voucher reconciliation tests.
- Bench testing on chosen biometric/RFID push hardware and bus GPS ingestion.
- WhatsApp Cloud API template verification.

- WhatsApp Cloud API template verification.