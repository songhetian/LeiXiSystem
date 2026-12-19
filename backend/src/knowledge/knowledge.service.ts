import { Injectable, NotFoundException, ForbiddenException, BadRequestException, UnauthorizedException, ConflictException, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { RedisService } from '../common/redis/redis.service';
import { ERROR_CODES } from '../common/error-codes';
import { beijingBusinessDate } from '../common/date.util';
import { signPreviewUrl, verifyPreviewToken } from './engine/preview-sign';
import { validateAttachment, MAX_FILE_SIZE } from './engine/attachment-security.util';

@Injectable()
export class KnowledgeService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private readonly filesService?: FilesService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  private readonly previewSecret = process.env.PREVIEW_SECRET || '';
  private readonly previewExpiresIn = 3600;

  // ===== 分类 =====
  async listCategories() {
    return this.prisma.knowledgeCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  }

  async createCategory(name: string, sortOrder?: number) {
    return this.prisma.knowledgeCategory.create({
      data: { name, sortOrder: sortOrder || 0 },
    });
  }

  async updateCategory(id: number, name: string, sortOrder?: number) {
    const cat = await this.prisma.knowledgeCategory.findUnique({ where: { id } });
    if (!cat) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_CATEGORY_NOT_FOUND, message: '分类不存在' });
    }
    return this.prisma.knowledgeCategory.update({
      where: { id },
      data: { name, sortOrder },
    });
  }

  async deleteCategory(id: number) {
    const cat = await this.prisma.knowledgeCategory.findUnique({ where: { id } });
    if (!cat) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_CATEGORY_NOT_FOUND, message: '分类不存在' });
    }
    await this.prisma.knowledgeCategory.delete({ where: { id } });
    return { success: true };
  }

  /**
   * 拖拽排序：按传入的 ids 顺序（从 0 递增）批量更新 sortOrder。
   */
  async reorderCategories(ids: number[]) {
    if (ids.length === 0) return { success: true };

    const existing = await this.prisma.knowledgeCategory.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (existing.length !== ids.length) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_CATEGORY_NOT_FOUND, message: '部分分类不存在' });
    }

    await Promise.all(
      ids.map((id, index) =>
        this.prisma.knowledgeCategory.update({
          where: { id },
          data: { sortOrder: index },
        }),
      ),
    );
    return { success: true };
  }

  // ===== 文章 =====
  async listArticles(params: {
    categoryId?: number;
    keyword?: string;
    page: number;
    pageSize: number;
    includeUnpublished?: boolean;
  }) {
    const { categoryId, keyword, page, pageSize, includeUnpublished } = params;
    // 未发布文章只对管理端（includeUnpublished）可见
    const where: any = includeUnpublished
      ? { deletedAt: null }
      : { status: 'published', deletedAt: null };
    if (categoryId) where.categoryId = categoryId;
    if (keyword) where.title = { contains: keyword };

    const [list, total] = await Promise.all([
      this.prisma.knowledgeArticle.findMany({
        where,
        include: { category: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.knowledgeArticle.count({ where }),
    ]);
    return { list, total, page, pageSize };
  }

  // 详情接口默认只返回已发布文章：列表已过滤 status='published'，详情若不过滤，
  // 任何登录用户都能靠 id 猜到并读到草稿/下线文章。
  async getArticleDetail(id: number, opts?: { includeUnpublished?: boolean; userId?: number }) {
    const article = await this.prisma.knowledgeArticle.findUnique({
      where: { id, deletedAt: null },
      include: {
        category: { select: { id: true, name: true } },
        attachments: true,
      },
    });
    if (!article || (!opts?.includeUnpublished && article.status !== 'published')) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }
    // 阅读计数异步写入（不阻塞详情响应）；失败只影响统计，不影响阅读
    void this.recordArticleView(id, opts?.userId).catch(() => {});
    return { ...article, viewCount: article.viewCount + 1 };
  }

  /** 记录一次阅读：文章总阅读量 +1，并按「用户/天」去重累计当日独立访客 */
  private async recordArticleView(articleId: number, userId?: number): Promise<void> {
    const uniqueViewer = await this.isUniqueViewerToday(articleId, userId);
    await Promise.all([
      this.prisma.knowledgeArticle.update({
        where: { id: articleId },
        data: { viewCount: { increment: 1 } },
      }),
      this.incrementDailyStat(articleId, uniqueViewer),
    ]);
  }

  /** 同一用户同一北京业务日内只计一次独立访客（Redis 不可用时退化为按次计数） */
  private async isUniqueViewerToday(articleId: number, userId?: number): Promise<boolean> {
    if (!userId || !this.redis) return true;
    const todayStr = beijingBusinessDate().toISOString().split('T')[0];
    const count = await this.redis.incrWithTtl(
      `knowledge:view:${articleId}:${todayStr}:${userId}`,
      2 * 24 * 3600,
    );
    if (count === 0) return true;
    return count === 1;
  }

  async createArticle(params: {
    categoryId: number;
    title: string;
    summary?: string;
    content?: string;
    status?: string;
    userId: number;
  }) {
    const { categoryId, title, summary, content, status, userId } = params;
    const cat = await this.prisma.knowledgeCategory.findUnique({ where: { id: categoryId } });
    if (!cat) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_CATEGORY_NOT_FOUND, message: '分类不存在' });
    }
    return this.prisma.knowledgeArticle.create({
      data: {
        categoryId,
        title,
        summary,
        content,
        status: status || 'published',
        createdBy: userId,
      },
    });
  }

  async updateArticle(id: number, params: {
    categoryId?: number;
    title?: string;
    summary?: string;
    content?: string;
    status?: string;
  }) {
    const article = await this.prisma.knowledgeArticle.findUnique({ where: { id, deletedAt: null } });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }
    return this.prisma.knowledgeArticle.update({
      where: { id },
      data: params,
    });
  }

  async deleteArticle(id: number) {
    const article = await this.prisma.knowledgeArticle.findUnique({ where: { id, deletedAt: null } });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }
    await this.prisma.knowledgeArticle.update({ where: { id }, data: { deletedAt: new Date() } });
    return { success: true };
  }

  async restoreArticle(id: number) {
    const article = await this.prisma.knowledgeArticle.findUnique({ where: { id } });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }
    if (!article.deletedAt) {
      throw new ConflictException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_DELETED, message: '文章未被删除，不可恢复' });
    }
    await this.prisma.knowledgeArticle.update({ where: { id }, data: { deletedAt: null } });
    return { success: true };
  }

  // ===== 附件 =====
  /**
   * 附件列表：不传分页参数时返回数组（兼容既有前端调用，最多返回 200 条兜底）；
   * 传 page / pageSize 时返回标准分页对象 { list, total, page, pageSize }。
   */
  async listAttachments(articleId: number, opts?: { page?: number; pageSize?: number }) {
    if (opts && (opts.page !== undefined || opts.pageSize !== undefined)) {
      const page = opts.page && opts.page > 0 ? opts.page : 1;
      const pageSize = opts.pageSize && opts.pageSize > 0 ? Math.min(opts.pageSize, 200) : 50;
      const [list, total] = await Promise.all([
        this.prisma.knowledgeAttachment.findMany({
          where: { articleId },
          orderBy: { id: 'asc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.prisma.knowledgeAttachment.count({ where: { articleId } }),
      ]);
      return { list, total, page, pageSize };
    }
    return this.prisma.knowledgeAttachment.findMany({
      where: { articleId },
      orderBy: { id: 'asc' },
      take: 200,
    });
  }

  async addAttachment(params: {
    articleId: number;
    fileName: string;
    fileUrl: string;
    fileSize?: number;
    mimeType?: string;
  }) {
    const article = await this.prisma.knowledgeArticle.findUnique({
      where: { id: params.articleId },
    });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }

    const validation = validateAttachment({
      fileName: params.fileName,
      fileSize: params.fileSize,
      mimeType: params.mimeType,
    });
    if (!validation.valid) {
      throw new BadRequestException({
        code: validation.errorCode ?? ERROR_CODES.KNOWLEDGE_ATTACHMENT_INVALID,
        message: validation.message ?? '附件校验失败',
      });
    }

    return this.prisma.knowledgeAttachment.create({
      data: {
        ...params,
        fileName: validation.sanitizedFileName ?? params.fileName,
      },
    });
  }

  async deleteAttachment(id: number) {
    const att = await this.prisma.knowledgeAttachment.findUnique({ where: { id } });
    if (!att) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ATTACHMENT_NOT_FOUND, message: '附件不存在' });
    }
    await this.prisma.knowledgeAttachment.delete({ where: { id } });
    return { success: true };
  }

  /**
   * 上传知识库附件：二进制流先经 FilesService 落盘（本地磁盘 / OSS 由 FILE_STORAGE 决定），
   * 校验通过后登记为文章附件。
   */
  async uploadAttachment(params: {
    articleId: number;
    buffer?: Buffer;
    stream?: import('stream').Readable;
    fileName: string;
    fileSize?: number;
    mimeType?: string;
  }) {
    const article = await this.prisma.knowledgeArticle.findUnique({
      where: { id: params.articleId },
    });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }

    const validation = validateAttachment({
      fileName: params.fileName,
      fileSize: params.fileSize,
      mimeType: params.mimeType,
    });
    if (!validation.valid) {
      throw new BadRequestException({
        code: validation.errorCode ?? ERROR_CODES.KNOWLEDGE_ATTACHMENT_INVALID,
        message: validation.message ?? '附件校验失败',
      });
    }

    if (!this.filesService) {
      throw new BadRequestException({ code: ERROR_CODES.INTERNAL_ERROR, message: '文件存储服务未就绪' });
    }
    // 既没有流也没有 buffer 时直接拒绝，避免把 undefined 传给存储层
    if (!params.stream && !params.buffer) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: '缺少文件内容' });
    }
    // 优先流式落盘（大文件不整体进内存）；仍兼容直接传 buffer 的调用方
    const saved = params.stream
      ? await this.filesService.saveStream(params.stream, params.fileName, 'knowledge', MAX_FILE_SIZE)
      : await this.filesService.save(params.buffer!, params.fileName, 'knowledge');

    return this.prisma.knowledgeAttachment.create({
      data: {
        articleId: params.articleId,
        fileName: validation.sanitizedFileName ?? params.fileName,
        fileUrl: saved.url,
        fileSize: params.fileSize ?? (saved as { size?: number }).size,
        mimeType: params.mimeType,
      },
    });
  }

  // ===== 预览签名 =====
  async getPreviewUrl(attachmentId: number) {
    if (!this.previewSecret) {
      throw new BadRequestException({ code: ERROR_CODES.INTERNAL_ERROR, message: '预览功能未配置：请设置 PREVIEW_SECRET 环境变量' });
    }
    const att = await this.prisma.knowledgeAttachment.findUnique({
      where: { id: attachmentId },
    });
    if (!att) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ATTACHMENT_NOT_FOUND, message: '附件不存在' });
    }
    const result = signPreviewUrl({
      fileUrl: att.fileUrl,
      fileName: att.fileName,
      attachmentId: att.id,
      secret: this.previewSecret,
      expiresIn: this.previewExpiresIn,
    });
    // 返回前端路由 URL，由前端页面使用 Open-File-Viewer 渲染
    return {
      previewUrl: `/knowledge/preview/${attachmentId}?token=${result.token}`,
      expiresAt: result.expiresAt,
      fileName: att.fileName,
    };
  }

  // ===== 预览 token 验证 =====
  verifyPreviewToken(token: string) {
    if (!token) {
      throw new BadRequestException({ code: ERROR_CODES.PARAM_INVALID, message: 'token 不能为空' });
    }
    const result = verifyPreviewToken(token, this.previewSecret);
    if (!result.valid) {
      return { valid: false, error: result.error };
    }
    return {
      valid: true,
      fileUrl: result.payload!.fileUrl,
      fileName: result.payload!.fileName,
      attachmentId: result.payload!.attachmentId,
      expiresAt: result.payload!.exp * 1000,
    };
  }

  // ===== 附件下载（验证预览 token 或 JWT）=====
  async downloadAttachment(attachmentId: number, token?: string, cookieHeader?: string) {
    // 1. 鉴权：优先验证预览 token，否则尝试 JWT cookie
    let authorized = false;
    let tokenFileUrl: string | undefined;
    let jwtUserId: number | undefined;

    if (token) {
      const result = this.verifyPreviewToken(token);
      if (result.valid) {
        authorized = true;
        tokenFileUrl = result.fileUrl;
      }
    }

    if (!authorized && cookieHeader) {
      const jwtToken = cookieHeader
        .split(';')
        .map((s) => s.trim())
        .find((s) => s.startsWith('access_token='))
        ?.split('=')[1];
      if (jwtToken) {
        try {
          const payload = await this.jwt.verifyAsync(jwtToken);
          authorized = true;
          jwtUserId = payload.sub;
        } catch {
          // JWT 无效，继续
        }
      }
    }

    if (!authorized) {
      throw new UnauthorizedException({ code: 5002, message: '无权限下载该附件' });
    }

    // 2. 查找附件（含文章状态）
    const att = await this.prisma.knowledgeAttachment.findUnique({
      where: { id: attachmentId },
      include: { article: { select: { status: true } } },
    });
    if (!att) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ATTACHMENT_NOT_FOUND, message: '附件不存在' });
    }

    // 3. IDOR 防护：如果通过预览 token 鉴权，校验 token 中的 fileUrl 与附件的 fileUrl 一致
    if (tokenFileUrl !== undefined && tokenFileUrl !== att.fileUrl) {
      throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权限访问该数据' });
    }

    // 4. JWT cookie 路径：权限校验 + published 状态校验
    //    已发布文章 → 需要 knowledge:view 权限
    //    未发布文章 → 需要 knowledge:manage 权限
    if (jwtUserId !== undefined) {
      const userPerms = await this.getUserPermissions(jwtUserId);
      const isPublished = att.article?.status === 'published';
      if (isPublished) {
        if (!userPerms.includes('knowledge:view')) {
          throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权限访问该数据' });
        }
      } else {
        if (!userPerms.includes('knowledge:manage')) {
          throw new ForbiddenException({ code: ERROR_CODES.DATA_NO_PERMISSION, message: '无权限访问该数据' });
        }
      }
    }

    // 5. 按当前存储驱动（本地磁盘 / OSS）打开文件读流
    if (!this.filesService) {
      throw new BadRequestException({ code: ERROR_CODES.INTERNAL_ERROR, message: '文件存储服务未就绪' });
    }
    const { stream } = await this.filesService.openStream(att.fileUrl);
    return {
      stream,
      fileName: att.fileName,
      mimeType: att.mimeType || 'application/octet-stream',
    };
  }

  // ===== 查询用户权限列表 =====
  private async getUserPermissions(userId: number): Promise<string[]> {
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId },
      include: {
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    });
    const perms = new Set<string>();
    for (const ur of userRoles) {
      for (const rp of ur.role.permissions) {
        perms.add(rp.permission.code);
      }
    }
    return Array.from(perms);
  }

  // ===== 阅读统计 =====
  async getArticleDailyStats(articleId: number, days: number = 7) {
    const article = await this.prisma.knowledgeArticle.findUnique({ where: { id: articleId } });
    if (!article) {
      throw new NotFoundException({ code: ERROR_CODES.KNOWLEDGE_ARTICLE_NOT_FOUND, message: '文章不存在' });
    }

    // 统计起点按北京业务日回溯（date 列为业务日，以 UTC 午夜存储）
    const startDate = new Date(beijingBusinessDate().getTime() - (days - 1) * 24 * 60 * 60 * 1000);

    const stats = await this.prisma.knowledgeArticleDailyStat.findMany({
      where: {
        articleId,
        date: { gte: startDate },
      },
      orderBy: { date: 'asc' },
    });

    return stats.map(s => ({
      date: s.date,
      viewCount: s.viewCount,
      uniqueViewers: s.uniqueViewers,
    }));
  }

  async getKnowledgeSummary() {
    const [totalArticles, totalCategories, totalViewsResult, todayStats] = await Promise.all([
      this.prisma.knowledgeArticle.count(),
      this.prisma.knowledgeCategory.count(),
      this.prisma.knowledgeArticle.aggregate({ _sum: { viewCount: true } }),
      this.prisma.knowledgeArticleDailyStat.aggregate({
        // date 列是 @db.Date（业务日），必须用业务日 00:00 等值匹配；
        // 传 new Date()（带时分秒）在 MySQL 下与 DATE 列永远不相等，今日阅读量会恒为 0。
        where: { date: beijingBusinessDate() },
        _sum: { viewCount: true },
      }),
    ]);

    return {
      totalArticles,
      totalCategories,
      totalViews: totalViewsResult._sum.viewCount || 0,
      todayViews: todayStats._sum.viewCount || 0,
    };
  }

  private async incrementDailyStat(articleId: number, isUniqueViewer: boolean = true) {
    // 按北京业务日归档：UTC 日期会让北京时间 00:00~08:00 的阅读落到前一天
    const todayStr = beijingBusinessDate().toISOString().split('T')[0];
    const uniqueInc = isUniqueViewer ? 1 : 0;
    await this.prisma.$executeRaw`
      INSERT INTO knowledge_article_daily_stats (article_id, date, view_count, unique_viewers)
      VALUES (${articleId}, ${todayStr}, 1, ${uniqueInc})
      ON DUPLICATE KEY UPDATE view_count = view_count + 1, unique_viewers = unique_viewers + ${uniqueInc}
    `;
  }
}
