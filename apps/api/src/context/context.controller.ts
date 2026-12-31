import { Controller, Get, UseGuards } from '@nestjs/common';
import type { ShellContext } from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { TenantContextGuard } from '../auth/tenant-context.guard';
import { TenantCtx, type TenantRequestContext } from '../auth/tenant-context.decorator';

@Controller('v1/context')
@UseGuards(TenantContextGuard)
export class ContextController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  async getShellContext(@TenantCtx() ctx: TenantRequestContext): Promise<ShellContext> {
    const [tenantRes, userRes, campusRes, ayRes, outboxRes] = await Promise.all([
      this.db.query<{ id: string; slug: string; name: string; is_single_school: boolean }>(
        `SELECT id, slug, name, is_single_school FROM public.tenants WHERE id = $1`,
        [ctx.tenantId],
      ),
      this.db.query<{ id: string; full_name: string; email: string | null; employee_code: string | null }>(
        `SELECT p.id, p.full_name, p.email, s.employee_code
           FROM public.profiles p
           LEFT JOIN public.staff s ON s.tenant_id = $1 AND s.user_id = p.id
          WHERE p.id = $2
          LIMIT 1`,
        [ctx.tenantId, ctx.userId],
      ),
      this.db.query<{ id: string; code: string; name: string; state_code: string }>(
        `SELECT id, code, name, state_code
           FROM public.campuses
          WHERE tenant_id = $1 AND is_active = true
            AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
          ORDER BY code`,
        [ctx.tenantId, ctx.campusIds],
      ),
      this.db.query<{ id: string; code: string; name: string; is_active: boolean }>(
        `SELECT id, code, name, is_active
           FROM public.academic_years
          WHERE tenant_id = $1
          ORDER BY starts_on DESC`,
        [ctx.tenantId],
      ),
      this.db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM public.outbox_events
          WHERE tenant_id = $1 AND status IN ('PENDING', 'FAILED')`,
        [ctx.tenantId],
      ),
    ]);

    const t = tenantRes.rows[0];
    const u = userRes.rows[0];
    const activeAy = ayRes.rows.find((y) => y.is_active) ?? ayRes.rows[0] ?? null;

    return {
      user: {
        id: ctx.userId,
        fullName: u?.full_name ?? 'User',
        email: u?.email ?? null,
        employeeCode: u?.employee_code ?? null,
      },
      tenant: {
        id: t.id,
        slug: t.slug,
        name: t.name,
        isSingleSchool: t.is_single_school,
      },
      activeRole: ctx.activeRole,
      allowedRoles: ctx.allowedRoles,
      activeCampusId: ctx.campusId,
      campuses: campusRes.rows.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        stateCode: c.state_code,
      })),
      academicYears: ayRes.rows.map((y) => ({
        id: y.id,
        code: y.code,
        name: y.name,
        isActive: y.is_active,
      })),
      activeAcademicYearId: activeAy?.id ?? null,
      syncQueueCount: Number(outboxRes.rows[0]?.cnt ?? 0),
    };
  }
}
