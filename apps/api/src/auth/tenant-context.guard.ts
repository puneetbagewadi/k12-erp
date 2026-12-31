import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { RoleCode } from '@k12-erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { isCampusAllowed, resolveStepUpMethod } from '../common/maker-checker';
import type { TenantRequestContext } from './tenant-context.decorator';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROLE_PRIORITY: RoleCode[] = [
  'SYSTEM_ADMIN',
  'TRUST_CFO',
  'CAMPUS_PRINCIPAL',
  'BURSAR',
  'HR_ADMIN',
  'ACADEMIC_COORDINATOR',
  'TEACHER',
  'STAFF_ESS',
  'GATE_SECURITY',
  'PARENT',
  'STUDENT',
];

@Injectable()
export class TenantContextGuard implements CanActivate {
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private async verifyBearerJwt(token: string): Promise<JWTPayload> {
    const jwksUrl = process.env.SUPABASE_JWKS_URL;
    if (jwksUrl) {
      if (!this.jwks) {
        this.jwks = createRemoteJWKSet(new URL(jwksUrl));
      }
      const { payload } = await jwtVerify(token, this.jwks);
      return payload;
    }
    const secret = process.env.SUPABASE_JWT_SECRET;
    if (secret) {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
        algorithms: ['HS256'],
      });
      return payload;
    }
    throw new UnauthorizedException('JWT verification is not configured');
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { tenantContext?: TenantRequestContext }>();
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? randomUUID();
    const clientIp = req.ip ?? null;
    const rawTenantId = (req.headers['x-tenant-id'] as string | undefined)?.trim() ?? null;
    const rawCampusId = (req.headers['x-campus-id'] as string | undefined)?.trim() ?? null;
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      await this.audit.logSecurityEvent({
        actorUserId: null,
        claimedTenantId: rawTenantId && UUID_RE.test(rawTenantId) ? rawTenantId : null,
        claimedCampusId: rawCampusId && UUID_RE.test(rawCampusId) ? rawCampusId : null,
        resourceType: req.path,
        reason: 'missing_bearer_token',
        requestId,
        clientIp,
      });
      throw new UnauthorizedException('Missing Bearer token');
    }

    let payload: JWTPayload;
    try {
      payload = await this.verifyBearerJwt(authHeader.slice(7).trim());
    } catch {
      await this.audit.logSecurityEvent({
        actorUserId: null,
        claimedTenantId: rawTenantId && UUID_RE.test(rawTenantId) ? rawTenantId : null,
        claimedCampusId: rawCampusId && UUID_RE.test(rawCampusId) ? rawCampusId : null,
        resourceType: req.path,
        reason: 'invalid_jwt',
        requestId,
        clientIp,
      });
      throw new UnauthorizedException('Invalid or expired JWT');
    }

    const userId = payload.sub;
    if (!userId || !UUID_RE.test(userId)) {
      throw new UnauthorizedException('JWT missing valid sub claim');
    }

    if (!rawTenantId || !UUID_RE.test(rawTenantId)) {
      await this.audit.logSecurityEvent({
        actorUserId: userId,
        claimedTenantId: null,
        claimedCampusId: null,
        resourceType: req.path,
        reason: 'missing_or_invalid_x_tenant_id',
        requestId,
        clientIp,
      });
      throw new ForbiddenException('Valid X-Tenant-Id header is required');
    }

    if (rawCampusId && !UUID_RE.test(rawCampusId)) {
      throw new ForbiddenException('Invalid X-Campus-Id header');
    }

    // Never trust client-supplied role/tenant claims — resolve strictly from DB memberships.
    const res = await this.db.query<{ role_code: RoleCode; campus_ids: string[] | null }>(
      `SELECT role_code, campus_ids
         FROM public.tenant_memberships
        WHERE tenant_id = $1
          AND user_id = $2
          AND status = 'ACTIVE'`,
      [rawTenantId, userId],
    );

    if (res.rows.length === 0) {
      await this.audit.logSecurityEvent({
        actorUserId: userId,
        claimedTenantId: rawTenantId,
        claimedCampusId: rawCampusId,
        resourceType: req.path,
        reason: 'cross_tenant_probe_or_inactive_membership',
        requestId,
        clientIp,
      });
      throw new ForbiddenException('Access denied for tenant');
    }

    const allowedRoles = res.rows.map((r) => r.role_code);
    const activeRole =
      ROLE_PRIORITY.find((r) => allowedRoles.includes(r)) ?? allowedRoles[0];

    const hasAllCampuses = res.rows.some((r) => !r.campus_ids || r.campus_ids.length === 0);
    const mergedCampusIds = hasAllCampuses
      ? null
      : Array.from(new Set(res.rows.flatMap((r) => r.campus_ids ?? [])));

    if (rawCampusId && !isCampusAllowed(mergedCampusIds, rawCampusId)) {
      await this.audit.logSecurityEvent({
        actorUserId: userId,
        claimedTenantId: rawTenantId,
        claimedCampusId: rawCampusId,
        resourceType: req.path,
        reason: 'unauthorized_campus_scope',
        requestId,
        clientIp,
      });
      throw new ForbiddenException('Access denied for requested campus');
    }

    const stepUpMethod = resolveStepUpMethod(
      {
        aal: typeof payload.aal === 'string' ? payload.aal : undefined,
        reauth_iat: typeof payload.reauth_iat === 'number' ? payload.reauth_iat : undefined,
        iat: typeof payload.iat === 'number' ? payload.iat : undefined,
      },
      Math.floor(Date.now() / 1000),
    );

    req.tenantContext = {
      userId,
      tenantId: rawTenantId,
      campusId: rawCampusId,
      activeRole,
      allowedRoles,
      campusIds: mergedCampusIds,
      stepUpMethod,
      clientIp,
      requestId,
    };

    return true;
  }
}
