import { Controller, Get, Post, Param, Query, UseGuards, HttpCode, Req, Body, ParseIntPipe } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { parsePagination } from '../common/pagination.util';
import type { RequestContext } from '../types/fastify';

@Controller('notifications')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Get()
  @HttpCode(200)
  @RequirePermission('personal:notification:view')
  async list(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('read') read?: string,
    @Query('type') type?: string,
    @Req() req?: RequestContext,
  ) {
    const { page: pageNum, pageSize: pageSizeNum } = parsePagination({ page, pageSize });
    const data = await this.notificationService.list(req!.user.id, {
      page: pageNum,
      pageSize: pageSizeNum,
      read: read === undefined ? undefined : read === 'true',
      type,
    });
    return { code: 0, data };
  }

  @Get('unread-count')
  @HttpCode(200)
  @RequirePermission('personal:notification:view')
  async unreadCount(@Req() req: RequestContext) {
    const data = await this.notificationService.unreadCount(req!.user.id);
    return { code: 0, data };
  }

  @Post(':id/read')
  @HttpCode(200)
  @RequirePermission('personal:notification:view')
  async markRead(@Param('id', ParseIntPipe) id: number, @Req() req: RequestContext) {
    const data = await this.notificationService.markRead(id, req!.user.id);
    return { code: 0, data };
  }

  @Post('read-all')
  @HttpCode(200)
  @RequirePermission('personal:notification:view')
  async readAll(@Req() req: RequestContext) {
    const data = await this.notificationService.markAllRead(req!.user.id);
    return { code: 0, data };
  }

  @Post('send')
  @HttpCode(200)
  @RequirePermission('system:notification:send')
  async send(@Body() body: any) {
    const data = await this.notificationService.send({
      title: body.title,
      content: body.content,
      type: body.type,
      targetType: body.targetType,
      departmentIds: body.departmentIds,
      userIds: body.userIds,
    });
    return { code: 0, data };
  }
}
