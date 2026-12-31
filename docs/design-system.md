# Design System — Stitch Handoff Tokens

## 1. Visual Direction
- **Style:** Restrained institutional Neumorphism for outer cards, navigation rails, and tactile controls, paired with crisp `1px` borders on dense financial, timetable, and attendance tables to protect readability and WCAG contrast.
- **Viewports:** Admin Web at `1440px`; Teacher and Parent mobile apps at `390px`.

## 2. Color Tokens
- **Canvas & Surfaces:**
  - Background Canvas: `#E9EEF5`
  - Raised Cards / Surfaces: `#EFF3F9`
  - Recessed Wells / Inputs: `#E2E8F0`
  - Table / Grid Hairline Borders: `#CBD5E1`
- **Neutral Ink:**
  - Primary Text: `#0F172A` (≥14.4:1 on all surfaces)
  - Secondary Text: `#475569` (≥6.1:1 on all surfaces)
  - Muted Text (large text ≥18px / ≥14px bold, icons, or non-critical meta only; use `#475569` for small text on `#E9EEF5`/`#E2E8F0`): `#64748B`
  - Inverse Text (on Midnight Indigo / solid dark buttons): `#FFFFFF`
- **Brand Accents:**
  - Primary (Midnight Indigo): `#1E3A8A` (≥8.4:1 on all surfaces)
  - Secondary (Slate Teal): `#0F766E` (4.69 on `#E9EEF5`, 4.92 on `#EFF3F9`; avoid for small text on `#E2E8F0` where contrast is 4.44)
- **Semantic Status (WCAG AA checked against `#E9EEF5` / `#EFF3F9` / `#E2E8F0`):**
  - Cleared / Approved / Paid: `#15803D` (icon/accent/border); use `#166534` for small text (≥5.78:1)
  - Pending / Offline Queued / Draft: `#B45309` (icon/accent/border); use `#92400E` for small text (≥5.75:1)
  - Overdue / LOP / Hold / Conflict: `#B91C1C` (≥5.25:1 on all surfaces)

## 3. Elevation, Radii & Icons
- **Neumorphic Dual Shadows (outer shells, nav rails, cards, tactile controls only — never inside table/ledger cells):**
  - Raised: light highlight top-left + subtle cool-slate shadow bottom-right
  - Recessed: soft inner shadow for inputs/wells/queued chips
- **Border Radii:** `8px` (inputs, chips, compact controls), `12px` (cards, drawers, tables), `16px` (modals, primary shell panels).
- **Icons:** `lucide-react` (Next.js) / `lucide-react-native` (Expo).

## 4. Typography
- **Font Family:** `Poppins` across headings, labels, navigation, and metrics.
- **Tabular Numerals:** Enforce `tabular-nums` on Student IDs, Staff IDs, INR totals, attendance percentages, voucher codes, and period grids.

## 5. State & Trust Indicators
- Explicitly separate **draft/queued** states (IndexedDB offline roll calls, pending substitutions) from **immutable/locked** states (posted journals, locked payroll runs, signed certificates).
- Keep active campus (`X-Campus-Id`), academic year, role, and sync-queue status visible in the persistent shell.