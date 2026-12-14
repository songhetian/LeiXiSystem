import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  HttpCode,
  BadRequestException,
  ParseIntPipe,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { PunchLocationReviewService } from './punch-location-review.service';
import { parsePagination } from '../common/pagination.util';
import { ERROR_CODES } from '../common/error-codes';
import type { RequestContext } from '../types/fastify';

const reviewSchema = z.object({
  note: z.string().trim().max(200).optional(),
});

// 定位异常审核（ADR-0027 批次四）：列表只读考勤数据，认可/作废属于考勤管理写操作
@ApiTags('打卡定位审核')
@Controller('attendance/punch/location-review')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class PunchLocationReviewController {
  constructor(private readonly reviewService: PunchLocationReviewService) {}

  @Get()
  @RequirePermission('attendance:view')
  async list(
    @Req() req: RequestContext,
    @Query('employeeNo') employeeNo?: string,
    @Query('locationStatus') locationStatus?: string,
    @Query('reviewStatus') reviewStatus?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.reviewService.list({
      userId: req.user.id,
      employeeNo,
      locationStatus,
      reviewStatus,
      startDate,
      endDate,
      page: pageNum,
      pageSize: pageSizeNum,
    });
    return { code: 0, message: 'ok', data };
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async approve(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: RequestContext,
    @Body() body: unknown,
  ) {
    const data = await this.reviewService.review(id, 'approve', req.user.id, this.parseNote(body));
    return { code: 0, message: 'ok', data };
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  async voidPunch(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: RequestContext,
    @Body() body: unknown,
  ) {
    const data = await this.reviewService.review(id, 'void', req.user.id, this.parseNote(body));
    return { code: 0, message: 'ok', data };
  }

  private parseNote(body: unknown): string | undefined {
    const parsed = reviewSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '参数校验失败' });
    }
    return parsed.data.note;
  }
}
