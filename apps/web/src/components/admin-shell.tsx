'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Building2,
  Calendar,
  CreditCard,
  GraduationCap,
  IdCard,
  Landmark,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Repeat2,
  Search,
  ShieldCheck,
  Bus,
  RefreshCw,
  UserPlus,
} from 'lucide-react';
import { useShell } from './shell-provider';

interface NavItem {
  label: string;
  href?: string;
  icon: React.ComponentType<{ className?: string }>;
  enabled: boolean;
  phaseBadge?: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Command Overview', icon: LayoutDashboard, enabled: false, phaseBadge: 'Phase 1 Next' },
  { label: 'Admissions CRM', href: '/admissions', icon: UserPlus, enabled: true },
  { label: 'Student Directory', href: '/students', icon: GraduationCap, enabled: true },
  { label: 'Fee & Razorpay Ledger', href: '/fees', icon: CreditCard, enabled: true },
  { label: 'Staff HRMS & Payroll', icon: IdCard, enabled: false, phaseBadge: 'Phase 1 Next' },
  { label: 'Substitution Grid', icon: Repeat2, enabled: false, phaseBadge: 'Phase 1 Next' },
  { label: 'Campus Ops & Safety', icon: Bus, enabled: false, phaseBadge: 'Phase 1 Next' },
  { label: 'TallyPrime Sync', icon: RefreshCw, enabled: false, phaseBadge: 'Phase 2/3' },
];

function formatRoleLabel(role?: string | null): string {
  if (!role) return 'Unauthenticated';
  return role
    .split('_')
    .map((p) => p.charAt(0) + p.slice(1).toLowerCase())
    .join(' ');
}

function getInitials(name?: string | null): string {
  if (!name) return 'ER';
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() ?? '')
    .join('');
}

export function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const {
    context,
    activeCampusId,
    activeAcademicYearId,
    searchQuery,
    setActiveCampusId,
    setActiveAcademicYearId,
    setSearchQuery,
  } = useShell();

  const syncCount = context?.syncQueueCount ?? 0;

  return (
    <div className="min-h-screen flex bg-canvas">
      {/* Persistent Left Navigation Rail (240px <-> 80px) */}
      <aside
        className={`${
          collapsed ? 'w-20' : 'w-60'
        } shrink-0 min-h-screen bg-surface border-r border-border flex flex-col justify-between p-3 transition-[width] duration-150`}
      >
        <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2 px-1 pt-1">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-9 h-9 rounded-sm bg-primary text-on-primary flex items-center justify-center shrink-0 neu-btn-primary">
                <Landmark className="w-5 h-5" aria-hidden="true" />
              </div>
              {!collapsed && (
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-on-surface leading-tight truncate">
                    {context?.tenant.name ?? 'Bengaluru K-12'}
                  </p>
                  <p className="text-[12px] font-medium text-on-surface-subtle truncate">
                    Trust ERP &amp; HRMS
                  </p>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-label={collapsed ? 'Expand navigation rail' : 'Collapse navigation rail'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-sm bg-surface text-on-surface-muted border border-border neu-btn-tactile hover:bg-surface-hover shrink-0"
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          <nav aria-label="Primary Navigation" className="flex flex-col gap-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = item.href ? pathname.startsWith(item.href) : false;

              if (!item.enabled || !item.href) {
                return (
                  <div
                    key={item.label}
                    aria-disabled="true"
                    title={`${item.label} (${item.phaseBadge ?? 'Locked'})`}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-sm text-on-surface-subtle/75 opacity-70 cursor-not-allowed select-none"
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                      {!collapsed && (
                        <span className="text-[13px] font-medium truncate">{item.label}</span>
                      )}
                    </span>
                    {!collapsed && item.phaseBadge && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-surface-recessed border border-border text-[10px] font-medium text-on-surface-subtle whitespace-nowrap">
                        {item.phaseBadge}
                      </span>
                    )}
                  </div>
                );
              }

              return (
                <Link
                  key={item.label}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={
                    isActive
                      ? 'flex items-center gap-3 px-3 py-2.5 rounded-sm bg-surface-recessed text-primary border border-border neu-recessed transition-colors duration-150'
                      : 'flex items-center gap-3 px-3 py-2.5 rounded-sm text-on-surface-muted hover:bg-surface-hover hover:text-on-surface transition-colors duration-150'
                  }
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                  {!collapsed && (
                    <span className="text-[13px] font-medium truncate">{item.label}</span>
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Bottom Executive Profile Card */}
        <div className="bg-surface-recessed border border-border rounded-sm p-2.5 neu-recessed flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-secondary text-on-secondary flex items-center justify-center shrink-0 text-[12px] font-semibold">
            {getInitials(context?.user.fullName)}
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-on-surface truncate">
                {context?.user.fullName ?? 'Sign in required'}
              </p>
              <p className="text-[12px] font-medium text-on-surface-subtle tabular-nums truncate">
                {formatRoleLabel(context?.activeRole)}
                {context?.user.employeeCode ? ` • ${context.user.employeeCode}` : ''}
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Top Utility Bar (56px target) */}
        <header className="min-h-[56px] bg-surface border-b border-border px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Campus Switcher (wired to X-Campus-Id) */}
            <div className="flex items-center gap-1.5 bg-surface-recessed border border-border rounded-sm px-2.5 py-1.5 neu-recessed">
              <Building2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
              <label htmlFor="campus-switcher" className="sr-only">
                Active Campus (X-Campus-Id)
              </label>
              <select
                id="campus-switcher"
                value={activeCampusId ?? ''}
                onChange={(e) => setActiveCampusId(e.target.value || null)}
                className="bg-transparent border-0 p-0 pr-2 text-[12px] font-medium text-on-surface focus:outline-none cursor-pointer"
              >
                <option value="">
                  Trust HQ ({context ? `All ${context.campuses.length} Campuses` : 'All Campuses'})
                </option>
                {(context?.campuses ?? []).map((campus) => (
                  <option key={campus.id} value={campus.id}>
                    {campus.name} ({campus.code})
                  </option>
                ))}
              </select>
            </div>

            {/* Academic Year Selector */}
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface border border-border neu-raised-sm text-[12px] font-medium text-primary tabular-nums">
              <Calendar className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <label htmlFor="ay-selector" className="sr-only">
                Academic Year
              </label>
              <select
                id="ay-selector"
                value={activeAcademicYearId ?? ''}
                onChange={(e) => setActiveAcademicYearId(e.target.value || null)}
                className="bg-transparent border-0 p-0 text-[12px] font-medium text-primary focus:outline-none cursor-pointer tabular-nums"
              >
                {(context?.academicYears ?? []).length === 0 ? (
                  <option value="">AY 2026–27</option>
                ) : (
                  context?.academicYears.map((ay) => (
                    <option key={ay.id} value={ay.id}>
                      AY {ay.code}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Server-Resolved Active Role Badge (read-only — never client-spoofed) */}
            <div
              className="inline-flex items-center gap-1.5 bg-surface border border-border rounded-sm px-2.5 py-1.5 neu-raised-sm"
              title="Role resolved server-side from tenant_memberships"
            >
              <ShieldCheck className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
              <span className="text-[12px] font-medium text-on-surface-subtle">Role:</span>
              <span className="text-[12px] font-semibold text-on-surface whitespace-nowrap">
                {formatRoleLabel(context?.activeRole)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative flex items-center">
              <Search
                className="w-4 h-4 text-on-surface-subtle absolute left-3 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="global-search" className="sr-only">
                Global search
              </label>
              <input
                id="global-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  pathname.startsWith('/students')
                    ? 'Search Student ID, Name, Guardian...'
                    : 'Search Inquiry ID, Student, Grade...'
                }
                className="w-72 pl-9 pr-3 py-1.5 rounded-sm bg-surface-recessed border border-border neu-recessed text-[12px] text-on-surface placeholder:text-on-surface-subtle focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border neu-raised-sm text-[12px] font-medium tabular-nums whitespace-nowrap ${
                syncCount > 0
                  ? 'bg-warning-container text-on-warning-container'
                  : 'bg-success-container text-on-success-container'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${syncCount > 0 ? 'bg-warning' : 'bg-success'}`}
                aria-hidden="true"
              />
              <span>{syncCount > 0 ? `Sync: ${syncCount} Queued` : 'Sync: Clear'}</span>
            </span>
          </div>
        </header>

        <div className="flex-1 min-w-0 flex flex-col">{children}</div>
      </div>
    </div>
  );
}
