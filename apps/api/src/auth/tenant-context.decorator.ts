import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { RoleCode, StepUpMethod } from '@k12-erp/contracts';

export interface TenantRequestContext {
  userId: string;
  tenantId: string;
  campusId: string | null; // null = HQ / all permitted campuses
  activeRole: RoleCode;
  allowedRoles: RoleCode[];
  campusIds: string[] | null;
  stepUpMethod: StepUpMethod | null;
  clientIp: string | null;
  requestId: string;
}

export const TenantCtx = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantRequestContext => {
    const req = ctx.switchToHttp().getRequest<{ tenantContext: TenantRequestContext }>();
    return req.tenantContext;
  },
);
