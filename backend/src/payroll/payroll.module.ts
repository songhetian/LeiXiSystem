import { Module } from '@nestjs/common';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';
import { PayslipController } from './payslip.controller';
import { PayslipService } from './payslip.service';
import { SocialInsuranceController } from './social-insurance.controller';
import { SocialInsuranceService } from './social-insurance.service';
import { NotificationModule } from '../notification/notification.module';
import { FilesModule } from '../files/files.module';

@Module({
  // FilesModule 供手写签名笔迹落盘（local / OSS 同口径）
  imports: [NotificationModule, FilesModule],
  controllers: [PayrollController, PayslipController, SocialInsuranceController],
  providers: [PayrollService, PayslipService, SocialInsuranceService],
  exports: [PayrollService, PayslipService, SocialInsuranceService],
})
export class PayrollModule {}
