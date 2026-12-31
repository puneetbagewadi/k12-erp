# Phase 1 Scope & Acceptance Criteria

## 1. In-Scope (Phase 1 MVP)
- Unified master data (`tenants`, `campuses`, `academic_years`, `profiles`, `tenant_memberships`, `students`, `staff`) + pgTAP-tested RLS + immutable `audit_logs` + `security_audit_events`.
- Admissions -> SIS enrollment handoff and Student 360 view (including TC hold visibility).
- Fee structures (`bigint` paise), gapless FY receipt series (`{CAMPUS_CODE}/{FY}/RCT/{SEQ}`), Razorpay webhook ingestion (signature-verified, idempotent, tested against `packages/contracts/fixtures/razorpay/`), receipt generation, and append-only ledger journals (starter CoA seeded).
- Daily attendance capture + absentee notification pipeline (SMS DLT + FCM push, IndexedDB offline queue with `client_event_id` deduplication + last-writer-wins with audit trail).
- Basic HRMS: staff profiles (no raw Aadhaar in Phase 1), leave approvals, maker-checker / step-up guardrails, and exportable payroll draft/lock preview keyed to `financial_year` + `statutory_rule_versions`.
- Transactional Postgres outbox (`FOR UPDATE SKIP LOCKED`) emitting canonical events with feature-flagged no-op/audit consumers for Phase 2/3 integrations.

## 2. Deferred (Phase 2/3)
- Period-wise attendance, grading / HPC, automated timetable solver & full substitution-to-payroll automation.
- Live MQTT bus telemetry, RFID turnstile/face-liveness hardware integration, hostel/library/gate ops.
- Automated TallyPrime XML push/reconciliation, WhatsApp Cloud API templates, Redis/BullMQ, and NEP 2020 50-hour CPD enforcement gates.

## 3. Acceptance Scenarios (Given / When / Then)
1. **Cross-Tenant Isolation:** Given User A belongs only to Tenant 1, when User A requests Tenant 2 records via API or RLS-scoped query, then access is denied (`403`/empty) and logged to `security_audit_events` without leaking Tenant 2's existence.
2. **Idempotent Fee Webhook:** Given a Razorpay settlement webhook is delivered twice with the same event/payment ID, when processed by NestJS, then only one `ledger_journals` posting is created and the duplicate returns `200 OK` safely.
3. **Immutable Ledger Correction:** Given a posted fee or payroll journal exists, when an update or delete is attempted, then the DB rejects mutation and forces a reversing journal entry referencing `reverses_journal_id`.
4. **Offline Attendance Sync:** Given a teacher records daily roll call offline in IndexedDB with `client_event_id` values, when connectivity returns, then records sync once without duplicates or lost entries (last-writer-wins with audit trail).
5. **Leave-to-Payroll Guardrail:** Given a payroll run is `LOCKED`, when a retroactive leave or allowance edit arrives, then it cannot mutate the locked run and routes to a draft adjustment/next-cycle queue.