import { Module } from '@nestjs/common';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';
import { PayslipController } from './payslip.controller';
import { PayslipService } from './payslip.service';
import { NotificationModule } from '../notification/notification.module';
import { FilesModule } from '../files/files.module';

@Module({
  // FilesModule 供手写签名笔迹落盘（local / OSS 同口径）
  imports: [NotificationModule, FilesModule],
  controllers: [PayrollController, PayslipController],
  providers: [PayrollService, PayslipService],
  exports: [PayrollService, PayslipService],
})
export class PayrollModule {}
