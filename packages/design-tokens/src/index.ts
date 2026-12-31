/**
 * Reconciled Design Tokens — Bengaluru K-12 Trust (Institutional Soft-UI)
 * Reconciles docs/stitch/bengaluru_k_12_trust_design_system.md with docs/design-system.md:
 * - Preserves crisp #CBD5E1 1px table hairlines (higher contrast than #D6DFEC)
 * - Uses WCAG AA-verified ink tokens (#171C21 / #42474D / #595F65, all >= 5.25:1 on slate surfaces)
 * - Adds darkened semantic text tokens (#166534, #92400E) for bare small text on #E9EEF5 / #EFF3F9 / #E2E8F0
 */

export const colors = {
  canvas: '#E9EEF5',
  surface: '#EFF3F9',
  surfaceRecessed: '#E2E8F0',
  surfaceHover: '#F4F7FC',
  border: '#CBD5E1',
  borderSoft: '#D6DFEC',
  borderStrong: '#94A3B8',

  ink: {
    primary: '#171C21', // >= 13.9:1
    secondary: '#42474D', // >= 7.6:1
    muted: '#595F65', // >= 5.25:1 (replaces #64748B which failed AA at 3.86-4.08)
    inverse: '#FFFFFF',
  },

  primary: '#1E3A8A',
  onPrimary: '#FFFFFF',
  primaryContainer: '#DCE1FF',
  onPrimaryContainer: '#05297A',

  secondary: '#0F766E',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#CCFBF1',
  onSecondaryContainer: '#003733',

  success: '#15803D', // icon/border/solid button
  successText: '#166534', // >= 5.78:1 on slate surfaces
  onSuccess: '#FFFFFF',
  successContainer: '#DCFCE7',
  onSuccessContainer: '#003916', // 11.97:1 on #DCFCE7

  warning: '#B45309', // icon/border/solid button
  warningText: '#92400E', // >= 5.75:1 on slate surfaces
  onWarning: '#FFFFFF',
  warningContainer: '#FEF3C7',
  onWarningContainer: '#532200', // 11.81:1 on #FEF3C7

  danger: '#B91C1C', // >= 5.25:1 on all slate surfaces
  onDanger: '#FFFFFF',
  dangerContainer: '#FEE2E2',
  onDangerContainer: '#690005', // 10.73:1 on #FEE2E2
} as const;

export const shadows = {
  raised: '-5px -5px 12px rgba(255, 255, 255, 0.85), 5px 5px 14px rgba(148, 163, 184, 0.30)',
  raisedSm: '-3px -3px 7px rgba(255, 255, 255, 0.85), 3px 3px 8px rgba(148, 163, 184, 0.28)',
  recessed: 'inset 3px 3px 6px rgba(148, 163, 184, 0.32), inset -3px -3px 6px rgba(255, 255, 255, 0.80)',
  btnPrimary: '-2px -2px 6px rgba(255, 255, 255, 0.65), 3px 3px 8px rgba(30, 58, 138, 0.28)',
} as const;

export const radii = {
  control: '8px',
  card: '12px',
  modal: '16px',
  pill: '9999px',
} as const;

export const fontFamily = {
  sans: ['var(--font-poppins)', 'Poppins', 'system-ui', 'sans-serif'],
} as const;
