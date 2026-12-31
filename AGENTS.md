# AGENTS.md

Guidelines and conventions for agents working in this repository.

## Project Overview

School ERP (K-12) application.

## Documentation

- [Architecture](docs/architecture.md)
- [Design System](docs/design-system.md)
- [Phase 1 Acceptance Criteria](docs/phase-1-acceptance.md)

## Monorepo Layout
- `apps/api/` — NestJS modular monolith API & Postgres outbox worker
- `apps/web/` — Next.js App Router Admin & Trust Leadership Web (1440px)
- `apps/mobile/` — Expo / PWA Teacher & Parent Companion (390px)
- `packages/db/migrations/` — raw SQL Supabase migrations (source of truth; start at `001_core_rls.sql`)
- `packages/db/tests/` — pgTAP RLS & invariant tests (`001_rls_isolation.sql`)
- `packages/contracts/` — shared OpenAPI/Zod contracts & webhook fixtures (`fixtures/razorpay/`)
- `packages/design-tokens/` — shared `Poppins` neumorphic tokens (Next.js + Expo)

## Working Conventions

# Repository Engineering Rules — Unified K-12 School ERP & HRMS

## Stack & Topology
- Monorepo with **pnpm + Turborepo**, NestJS (TypeScript) modular monolith API, Next.js App Router (1440px Admin Web), Expo/PWA (390px Teacher & Parent mobile), Supabase (Postgres + RLS + Storage), and Postgres transactional outbox (`FOR UPDATE SKIP LOCKED`) workers. (Defer Redis/BullMQ until Phase 2+ unless rate-limiting/caching requires it.)
- Schema source of truth: **raw SQL Supabase migrations + pgTAP RLS tests** (typed access via `supabase gen types` + Kysely or SQL-first repository layer—do not duplicate schema in an ORM).
- Supavisor pooling: transaction mode (port `6543`, prepared statements disabled where required) for stateless API/edge traffic; session/direct mode (port `5432`) for migrations, pgTAP, and dedicated worker connections.
- Phased delivery: build Phase 1 (core master data, RBAC/RLS, Admissions -> SIS, fees & reconciliation, daily attendance + alerts, basic HRMS/leave/payroll export) before Phase 2/3 hardware or auxiliary scope.

## Non-Negotiable Invariants
1. Multi-tenancy: 1 Trust/Society (or standalone school) = 1 `tenant_id`, with `campuses(id, tenant_id, ...)` and `campus_id` on campus-scoped tables. Every tenant-scoped table has `tenant_id` and RLS enabled; memberships live in `tenant_memberships(tenant_id, user_id, role_code, status, campus_ids)`. Never trust client-supplied tenant/campus/role claims for privileged writes.
2. Service boundary: Client apps use anon/user JWT for scoped reads and signed Storage URLs. Privileged mutations, ledger postings, and payroll runs go through NestJS using server-side credentials.
3. Ledger & audit immutability: `ledger_journals` supports `DRAFT` -> `POSTED` (or direct `POSTED` insert); once `status = 'POSTED'`, never `UPDATE` or `DELETE` posted `ledger_journals`, `ledger_entries`, or `audit_logs`. Use reversing entries (`reverses_journal_id`) and `idempotency_key` uniqueness. Cross-tenant probes and auth failures log to `security_audit_events` (never fabricate a target `tenant_id`).
4. Money & calendars: Store all monetary amounts as integer minor units (`bigint` paise) everywhere in DB, APIs, and webhooks; format to INR only in the UI. Keep `academic_years` (terms, promotions, fee schedules, 9- vs. 12-month contracts) separate from `financial_year` (`YYYY-YY`, Apr–Mar, statutory/tax ledgers).
5. Offline sync split: Queue daily attendance roll calls and draft entries in IndexedDB with `client_event_id` (last-writer-wins with deduplication + audit trail); keep fees, payroll, and server-authoritative mutations protected by optimistic version checks. (Grading/HPC moves to Phase 2.)
6. Domain events: Write state mutations and `outbox_events` rows in the same DB transaction.
7. Statutory rules & DPDP: Keep EPF/ESIC/PT/TDS slabs versioned by `effective_from` and `jurisdiction_state` in `statutory_rule_versions`—never hardcode one-off constants inside payroll math. Do not store raw Aadhaar numbers in Phase 1 (use tokenized/redacted refs + consent logs).

## Verification Standards
- Every schema migration must include pgTAP RLS tenant-isolation tests (proving Tenant A cannot read/write Tenant B).
- Webhook handlers must verify signatures, enforce idempotency, and cover replay/duplicate fixtures (under `packages/contracts/fixtures/razorpay/`).
