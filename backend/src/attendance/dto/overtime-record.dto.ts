import { IsString, IsNotEmpty, IsOptional, IsInt, IsNumber, IsIn } from 'class-validator';

export class CreateOvertimeDto {
  @IsInt()
  employeeId!: number;

  @IsString()
  @IsNotEmpty()
  overtimeDate!: string;

  @IsString()
  @IsNotEmpty()
  startTime!: string;

  @IsString()
  @IsNotEmpty()
  endTime!: string;

  @IsNumber()
  hours!: number;

  @IsString()
  @IsOptional()
  reason?: string;

  /** 补偿方式：comp_time 转调休 / overtime_pay 转加班费 / pending 保留待选（缺省按系统设置，ADR-0043） */
  @IsIn(['comp_time', 'overtime_pay', 'pending'])
  @IsOptional()
  compensation?: 'comp_time' | 'overtime_pay' | 'pending';
}

export class ChooseOvertimeCompensationDto {
  @IsIn(['comp_time', 'overtime_pay'])
  compensation!: 'comp_time' | 'overtime_pay';
}

/**
 * 加班审批通过/驳回通用入参（仅评论可选）。
 * 被 overtime-records.controller 的 approve / reject 端点复用。
 */
export class OvertimeActionDto {
  @IsString()
  @IsOptional()
  comment?: string;
}
