import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async logSecurityEvent(params: {
    actorUserId: string | null;
    claimedTenantId: string | null;
    claimedCampusId: string | null;
    resourceType: string;
    resourceId?: string | null;
    reason: string;
    requestId?: string | null;
    clientIp?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO public.security_audit_events
           (actor_user_id, claimed_tenant_id, claimed_campus_id, resource_type, resource_id, reason, request_id, client_ip, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          params.actorUserId,
          params.claimedTenantId,
          params.claimedCampusId,
          params.resourceType,
          params.resourceId ?? null,
          params.reason,
          params.requestId ?? null,
          params.clientIp ?? null,
          JSON.stringify(params.metadata ?? {}),
        ],
      );
    } catch {
      // Never swallow original auth failure; security logging errors surface in server logs.
    }
  }

  async logDomainEventTx(
    client: PoolClient,
    params: {
      tenantId: string;
      campusId: string | null;
      actorUserId: string;
      actorRoleCode: string;
      action: string;
      outcome?: 'ALLOWED' | 'DENIED';
      resourceType: string;
      resourceId: string;
      beforeState?: unknown;
      afterState?: unknown;
      metadata?: Record<string, unknown>;
      requestId?: string | null;
      clientIp?: string | null;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO public.audit_logs
         (tenant_id, campus_id, actor_user_id, actor_role_code, action, outcome, resource_type, resource_id, before_state, after_state, metadata, request_id, client_ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13)`,
      [
        params.tenantId,
        params.campusId,
        params.actorUserId,
        params.actorRoleCode,
        params.action,
        params.outcome ?? 'ALLOWED',
        params.resourceType,
        params.resourceId,
        params.beforeState ? JSON.stringify(params.beforeState) : null,
        params.afterState ? JSON.stringify(params.afterState) : null,
        JSON.stringify(params.metadata ?? {}),
        params.requestId ?? null,
        params.clientIp ?? null,
      ],
    );
  }

  async enqueueOutboxTx(
    client: PoolClient,
    params: {
      tenantId: string;
      campusId: string | null;
      eventType: string;
      aggregateType: string;
      aggregateId: string;
      payload: Record<string, unknown>;
      idempotencyKey: string;
    },
  ): Promise<string> {
    const res = await client.query<{ id: string }>(
      `INSERT INTO public.outbox_events
         (tenant_id, campus_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       RETURNING id`,
      [
        params.tenantId,
        params.campusId,
        params.eventType,
        params.aggregateType,
        params.aggregateId,
        JSON.stringify(params.payload),
        params.idempotencyKey,
      ],
    );
    return res.rows[0].id;
  }
}
