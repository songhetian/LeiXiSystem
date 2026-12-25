import { Controller, Get, Query, UseGuards, BadRequestException } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { GeocodeService } from './geocode.service';
import { ERROR_CODES } from '../common/error-codes';

@Controller('attendance/geo')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class GeocodeController {
  constructor(private readonly geocodeService: GeocodeService) {}

  /** 地点搜索（管理端设置打卡点：搜地点 → 选半径即可） */
  @Get('place-search')
  @RequirePermission('attendance:location:manage')
  async placeSearch(@Query('keyword') keyword?: string, @Query('city') city?: string) {
    const kw = (keyword || '').trim();
    if (!kw) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '请输入搜索关键词' });
    }
    const data = await this.geocodeService.searchPlaces(kw, city);
    return { code: 0, message: 'ok', data };
  }
}
