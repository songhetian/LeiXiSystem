import { IsString, IsNotEmpty, IsOptional, IsNumber, IsInt, Min, Max, IsObject, IsIn } from 'class-validator';

export class CreatePlanDto {
  @IsString()
  @IsNotEmpty()
  code!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  city!: string;

  /** 各险种比例（百分比）：{ pension:{company,personal}, ... }，结构在 service 校验 */
  @IsObject()
  rates!: Record<string, { company?: number; personal?: number }>;

  @IsNumber()
  @Min(0)
  baseMin!: number;

  @IsNumber()
  @Min(0)
  baseMax!: number;

  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdatePlanDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsObject()
  rates?: Record<string, { company?: number; personal?: number }>;

  @IsOptional()
  @IsNumber()
  @Min(0)
  baseMin?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  baseMax?: number;

  /** active / disabled */
  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: string;

  @IsOptional()
  @IsString()
  description?: string;
}

export class PreviewAmountsDto {
  @IsInt()
  planId!: number;

  @IsNumber()
  baseAmount!: number;
}

export class SaveEnrollmentDto {
  @IsInt()
  employeeId!: number;

  @IsInt()
  planId!: number;

  @IsNumber()
  baseAmount!: number;

  /** 起缴月份 YYYY-MM */
  @IsString()
  @IsNotEmpty()
  startMonth!: string;

  /** 申报月份 YYYY-MM（可空 = 历史登记，不参与唯一约束） */
  @IsOptional()
  @IsString()
  month?: string;

  /** self=公司自缴 / agency=智能社保代缴 */
  @IsOptional()
  @IsIn(['self', 'agency'])
  paymentMethod?: string;

  /** pending / insured / stopping / stopped */
  @IsOptional()
  @IsIn(['pending', 'insured', 'stopping', 'stopped'])
  status?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class UpdateEnrollmentDto {
  @IsOptional()
  @IsNumber()
  baseAmount?: number;

  @IsOptional()
  @IsIn(['pending', 'insured', 'stopping', 'stopped'])
  status?: string;

  @IsOptional()
  @IsIn(['self', 'agency'])
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}
