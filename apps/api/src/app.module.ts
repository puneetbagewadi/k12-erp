import { Module } from '@nestjs/common';
import { DatabaseService } from './database/database.service';
import { AuditService } from './audit/audit.service';
import { TenantContextGuard } from './auth/tenant-context.guard';
import { HealthController } from './health.controller';
import { ContextController } from './context/context.controller';
import { AdmissionsController } from './admissions/admissions.controller';
import { StudentsController } from './students/students.controller';
import { FeesController } from './fees/fees.controller';
import { RazorpayWebhookController } from './fees/razorpay-webhook.controller';
import { AttendanceController } from './attendance/attendance.controller';
import { HrmsController } from './hrms/hrms.controller';

@Module({
  controllers: [
    HealthController,
    ContextController,
    AdmissionsController,
    StudentsController,
    FeesController,
    RazorpayWebhookController,
    AttendanceController,
    HrmsController,
  ],
  providers: [DatabaseService, AuditService, TenantContextGuard],
})
export class AppModule {}
