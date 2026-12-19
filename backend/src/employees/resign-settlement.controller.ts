import {
  Controller,
  Get,
  Post,
  Param,
  Req,
  UseGuards,
  HttpCode,
  ParseIntPipe,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { ResignSettlementService } from './resign-settlement.service';
import type { RequestContext } from '../types/fastify';

@Controller('employees')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class ResignSettlementController {
  constructor(private readonly resignSettlementService: ResignSettlementService) {}

  /** 执行离职结算（HR，幂等） */
  @Post(':id/resign-settlement')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  async settle(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.resignSettlementService.settle(id, req.user.id);
    return { code: 0, message: 'ok', data };
  }

  /** 查询结算单与分来源明细 */
  @Get(':id/resign-settlement')
  @HttpCode(200)
  @RequirePermission('employee:view')
  async get(@Param('id', ParseIntPipe) id: number) {
    const data = await this.resignSettlementService.get(id);
    return { code: 0, message: 'ok', data };
  }
}
