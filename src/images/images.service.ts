import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from '../courses/courses.service';
import { apiError } from '../common/api-error';
import { PictureKind, PictureRateLimitError, PixabayProvider } from './pixabay.provider';
import { PickPictureDto } from './pick-picture.dto';

// One Pixabay key serves every company and allows 100 requests a minute, so each company gets a share of it.
const COMPANY_REQUESTS_PER_MINUTE = 30;

@Injectable()
export class ImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: PixabayProvider,
    private readonly courses: CoursesService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // The company switch (off by default) and the server key must both be there.
  async status(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { imageSearchEnabled: true } });
    return { enabled: org.imageSearchEnabled && this.provider.available, source: 'Pixabay' };
  }

  private async assertOn(orgId: string) {
    if (!(await this.status(orgId)).enabled) throw new ForbiddenException('Picture search is switched off for this company');
    const key = `pixabay-use:${orgId}:${Math.floor(Date.now() / 60_000)}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, 120);
    if (used > COMPANY_REQUESTS_PER_MINUTE) throw this.busy();
  }

  private busy() {
    return apiError(429, 'pictures_rate_limited', 'Too many picture searches right now. Try again in a minute.');
  }

  async search(orgId: string, query: string, kind: PictureKind, wide: boolean) {
    await this.assertOn(orgId);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { defaultLanguage: true } });
    try {
      return await this.provider.search(query, kind, wide, org.defaultLanguage);
    } catch (error) {
      if (error instanceof PictureRateLimitError) throw this.busy();
      throw apiError(502, 'pictures_unavailable', 'The picture service did not answer. Try again.');
    }
  }

  // Downloads the picture to our own storage, so learners never load anything from the picture service.
  async pick(ability: AppAbility, orgId: string, dto: PickPictureDto) {
    await this.assertOn(orgId);
    let file;
    try {
      file = await this.provider.download(dto.id);
    } catch (error) {
      if (error instanceof PictureRateLimitError) throw this.busy();
      throw apiError(502, 'pictures_unavailable', 'That picture could not be loaded. Try another.');
    }
    const updated = await this.courses.setBlockContent(ability, dto.moduleId, dto.lessonId, dto.blockId, {
      buffer: file.buffer,
      mimetype: file.mimetype,
      originalname: `pixabay-${file.hit.id}.${file.extension}`,
    } as Express.Multer.File);
    const block = await this.prisma.lessonBlock.findUnique({ where: { id: dto.blockId } });
    if (!block) throw new NotFoundException('Block not found');
    const json = (block.contentJson && typeof block.contentJson === 'object' && !Array.isArray(block.contentJson) ? block.contentJson : {}) as Record<string, unknown>;
    return this.prisma.lessonBlock.update({
      where: { id: dto.blockId },
      data: { contentJson: { ...json, alt: typeof json.alt === 'string' && json.alt ? json.alt : file.hit.tags.slice(0, 200), credit: { source: 'Pixabay', author: file.hit.author, url: file.hit.pageUrl } } },
    }).then((b) => ({ ...b, contentKey: updated.contentKey }));
  }
}
