import { Module } from '@nestjs/common';
import { ShiftsController } from './shifts.controller';
import { ShiftsService } from './shifts.service';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';
import { PunchLogsController } from './punch-logs.controller';
import { PunchLogsService } from './punch-logs.service';
import { PunchSyncService } from './punch-sync.service';
import { VacationService } from './vacation.service';
import { VacationController } from './vacation.controller';
import { VacationTypeService } from './vacation-type.service';
import { VacationTypeController } from './vacation-type.controller';
import { LeaveRecordsController } from './leave-records.controller';
import { OvertimeRecordsController } from './overtime-records.controller';
import { AttendanceDailyService } from './attendance-daily.service';
import { AttendanceDailyController } from './attendance-daily.controller';
import { AttendanceMonthlyService } from './attendance-monthly.service';
import { AttendanceMonthlyController } from './attendance-monthly.controller';
import { AttendanceDailyRecalcService } from './attendance-daily-recalc.service';
import { VacationBalanceSchedulerService } from './vacation-balance-scheduler.service';
import { PunchMakeupService } from './punch-makeup.service';
import { PunchMakeupController } from './punch-makeup.controller';
import { PunchDeviceService } from './punch-device.service';
import { PunchDeviceController } from './punch-device.controller';
import { PunchService } from './punch.service';
import { GeocodeService } from './geocode.service';
import { GeocodeController } from './geocode.controller';
import { PunchController } from './punch.controller';
import { PunchLocationReviewService } from './punch-location-review.service';
import { PunchLocationReviewController } from './punch-location-review.controller';
import { XFacePushController } from './push/xface-push.controller';
import { XFacePushService } from './push/xface-push.service';
import { AttendanceSettingsService } from './settings.service';
import { AttendanceSettingsController } from './settings.controller';
import { OvertimeRulesService } from './overtime-rules.service';
import { OvertimeRulesController } from './overtime-rules.controller';
import { CompTimeController } from './comp-time.controller';
import { ApprovalModule } from '../approval/approval.module';
import { NotificationModule } from '../notification/notification.module';
import { AttendanceApprovalListener } from './attendance-approval.listener';
import { ExceptionRulesController, ExceptionsController } from './exception-rules.controller';
import { ExceptionRulesService } from './exception-rules.service';
import { DeductionRulesController } from './deduction-rules.controller';
import { DeductionRulesService } from './deduction-rules.service';
import { AttendanceAuditController } from './attendance-audit.controller';
import { AttendanceAuditService } from './attendance-audit.service';
import { AttendanceGroupsController } from './attendance-groups.controller';
import { AttendanceGroupsService } from './attendance-groups.service';
import { FieldWorkController } from './field-work.controller';
import { FieldWorkService } from './field-work.service';
import { RemoteWorkController } from './remote-work.controller';
import { RemoteWorkService } from './remote-work.service';
import { AttendanceReportController } from './attendance-report.controller';
import { AttendanceReportService } from './attendance-report.service';

@Module({
  imports: [ApprovalModule, NotificationModule],
  controllers: [
    ShiftsController,
    SchedulesController,
    PunchLogsController,
    VacationController,
    VacationTypeController,
    LeaveRecordsController,
    OvertimeRecordsController,
    AttendanceDailyController,
    AttendanceMonthlyController,
    PunchMakeupController,
    PunchDeviceController,
    PunchController,
    GeocodeController,
    PunchLocationReviewController,
    XFacePushController,
    AttendanceSettingsController,
    OvertimeRulesController,
    CompTimeController,
    ExceptionRulesController,
    ExceptionsController,
    DeductionRulesController,
    AttendanceAuditController,
    AttendanceGroupsController,
    FieldWorkController,
    RemoteWorkController,
    AttendanceReportController,
  ],
  providers: [
    ShiftsService,
    SchedulesService,
    PunchLogsService,
    PunchSyncService,
    VacationService,
    VacationTypeService,
    AttendanceDailyService,
    AttendanceDailyRecalcService,
    VacationBalanceSchedulerService,
    AttendanceMonthlyService,
    PunchMakeupService,
    PunchDeviceService,
    PunchService,
    GeocodeService,
    PunchLocationReviewService,
    XFacePushService,
    AttendanceSettingsService,
    OvertimeRulesService,
    AttendanceApprovalListener,
    ExceptionRulesService,
    DeductionRulesService,
    AttendanceAuditService,
    AttendanceGroupsService,
    FieldWorkService,
    RemoteWorkService,
    AttendanceReportService,
  ],
  exports: [
    ShiftsService,
    SchedulesService,
    PunchLogsService,
    PunchSyncService,
    VacationService,
    VacationTypeService,
    AttendanceDailyService,
    AttendanceDailyRecalcService,
    AttendanceMonthlyService,
    PunchMakeupService,
    PunchDeviceService,
    PunchService,
    AttendanceSettingsService,
    OvertimeRulesService,
    ExceptionRulesService,
    DeductionRulesService,
    FieldWorkService,
    RemoteWorkService,
    AttendanceReportService,
  ],
})
export class AttendanceModule {}
