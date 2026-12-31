---
name: "Bengaluru K-12 Trust — Institutional Soft-UI"
description: "Refined, restrained Neumorphic design system for multi-campus Indian K-12 School ERP and Education-Native HRMS platforms."
---

## Overview

This design system powers a Unified K-12 School ERP and Education-Native HRMS platform built for multi-campus educational trusts in India (such as Bengaluru K-12 Trust). The interface is designed for executive clarity across roles—CFOs, Principals, Bursars, Academic Coordinators, Teachers, and Parents—balancing high-density financial, attendance, and compliance workflows with a calm, tactile physical presence.

The visual language uses **Refined, Restrained Neumorphism (Soft-UI)** tailored for enterprise institutional software:
- Warm-cool slate surfaces (`#E9EEF5` canvas, `#EFF3F9` raised cards) replace stark white glare with composed, low-fatigue contrast.
- Subtle dual-direction shadows (soft top-left light highlight, muted bottom-right cool-slate shadow) are paired with crisp `1px` borders (`#D6DFEC`) so data tables, ledgers, and action feeds remain sharp and scannable.
- Gentle recessed/pressed inner-shadow wells distinguish active navigation items, search inputs, and KPI metric wells from raised interactive controls.

## Colors

The palette anchors on a warm-cool slate base with **Deep Midnight Indigo** (`#1E3A8A`) as the primary institutional accent and **Muted Slate-Teal** (`#0F766E`) as the secondary operational accent. Semantic indicators are strictly reserved for status and compliance signals (Emerald `#15803D` for cleared/approved, Amber `#B45309` for pending/offline-queued, Crimson `#B91C1C` for LOP/holds/overdue).

All foreground/background pairs meet WCAG AA contrast (>= 4.5:1 for body text, >= 3:1 for large text and UI boundaries).

```yaml
colors:
  canvas: "#E9EEF5"
  surface: "#EFF3F9"
  surface-recessed: "#E2E8F2"
  surface-hover: "#F4F7FC"
  on-surface: "#171C21"
  on-surface-muted: "#42474D"
  on-surface-subtle: "#595F65"
  border: "#D6DFEC"
  border-strong: "#C2C7CE"

  primary: "#1E3A8A"
  on-primary: "#FFFFFF"
  primary-container: "#DCE1FF"
  on-primary-container: "#05297A"

  secondary: "#0F766E"
  on-secondary: "#FFFFFF"
  secondary-container: "#CCFBF1"
  on-secondary-container: "#003733"

  success: "#15803D"
  on-success: "#FFFFFF"
  success-container: "#DCFCE7"
  on-success-container: "#003916"

  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF3C7"
  on-warning-container: "#532200"

  danger: "#B91C1C"
  on-danger: "#FFFFFF"
  danger-container: "#FEE2E2"
  on-danger-container: "#690005"
```

## Typography

**Poppins** is used across all headings, labels, navigation, and metrics to provide geometric clarity and consistent x-height across English and Indian institutional terminology. All numeric metrics—INR totals (`₹`), attendance percentages, Student IDs, Staff IDs, and journal references—must use `tabular-nums` (`font-variant-numeric: tabular-nums`) so columns and KPI wells align vertically without jitter.

```yaml
typography:
  display-lg:
    fontFamily: "Poppins"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Poppins"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Poppins"
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.25px
  headline-md:
    fontFamily: "Poppins"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 26px
    letterSpacing: -0.15px
  headline-sm:
    fontFamily: "Poppins"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 22px
  title-md:
    fontFamily: "Poppins"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
  body-md:
    fontFamily: "Poppins"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
  body-sm:
    fontFamily: "Poppins"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
  label-lg:
    fontFamily: "Poppins"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 18px
  label-md:
    fontFamily: "Poppins"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
  label-sm:
    fontFamily: "Poppins"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 14px
    letterSpacing: 0.2px
```

## Layout & Spacing

The application targets a **1440px desktop viewport** using a persistent, collapsible **240px left navigation rail** and a compact top utility bar (`56px` height) housing the Campus/Tenant Switcher, Academic Year pill, Role Switcher, Global Search, and Sync status pill.

The main workspace uses a **12-column fluid grid** with `20px` gutters (`gutter-lg`) and `24px` outer page padding (`page-margin`). Spacing follows a strict `4px` / `8px` rhythmic scale:
- Top KPI row: 4 equal columns (`3` cols each on 12-col grid).
- Primary operational split: Left `8` columns (Campus Comparison Table) and Right `4` columns (Actionable Exceptions Feed).
- Bottom strip: Full `12`-column compact Audit & Ledger Timeline.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 20px
  gutter-xl: 24px
  section: 24px
  page-margin: 24px
```

## Elevation & Depth

Elevation is expressed through **Restrained Neumorphic Dual-Direction Shadows** combined with **Crisp 1px Borders** (`#D6DFEC`) so soft-UI surfaces never lose edge definition:
- **Raised Card (`#EFF3F9`):** `box-shadow: -5px -5px 12px rgba(255, 255, 255, 0.85), 5px 5px 14px rgba(148, 163, 184, 0.30);` paired with `1px solid #D6DFEC`.
- **Soft Tactile Button / Control:** `box-shadow: -3px -3px 7px rgba(255, 255, 255, 0.85), 3px 3px 8px rgba(148, 163, 184, 0.28);` with a `1px solid #D6DFEC` border; depresses to an inset shadow on `:active`.
- **Recessed / Pressed Well (`#E2E8F2`):** Used for active navigation items, search inputs, segmented switches, and KPI inner metric wells: `box-shadow: inset 3px 3px 6px rgba(148, 163, 184, 0.32), inset -3px -3px 6px rgba(255, 255, 255, 0.80);` paired with `1px solid #D6DFEC`.
- **Guardrails:** Never use heavy drop shadows, neon glows, or gradient blobs.

## Shapes

Corners are disciplined and architectural—never oversized rounded blobs:
- `sm` (`6px`): Inputs, compact badges, table tags, and inline action chips.
- `DEFAULT` (`10px`): Buttons, navigation items, and exception cards.
- `md` (`12px`): Primary KPI cards, data table containers, and side panels.
- `lg` (`16px`): Major modal dialogs or outer shell frames.
- `full` (`9999px`): Status pills, academic year pill, and avatars.

```yaml
rounded:
  sm: 6px
  DEFAULT: 10px
  md: 12px
  lg: 16px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp, tactile, and restrained. Interactive controls respond immediately (`120ms`) to simulate physical key/switch depression without layout shift.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone:** Executive, institutional, and precise—written for trust finance officers, school principals, and bursars in India.
- **Capitalisation:** Sentence case for table descriptions and feed items; Title Case for navigation items, KPI titles, and primary action buttons.
- **Action Labels:** Verb-led and outcome-specific (`Approve & Assign Sub`, `Review Dues`, `Reconcile Batch`, `Export Tally XML`), never generic (`Submit`, `OK`).
- **Numbers & Formatting:** Indian numbering system for INR (`₹48,62,400`, `₹1.42 Cr`), percentage to one decimal place (`96.4%`), and monospace-aligned tabular numerals for IDs (`STU-BLR-4082`, `STF-1194`, `#JRN-4092`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Table** → `@components/table.html` — `table-standard`, `table-interactive`, `table-selectable`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
