import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from '../courses/courses.service';
import { apiError } from '../common/api-error';
import { PictureKind, PixabayProvider } from './pixabay.provider';
import { PickPictureDto } from './pick-picture.dto';

@Injectable()
export class ImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: PixabayProvider,
    private readonly courses: CoursesService,
  ) {}

  // The company switch (off by default) and the server key must both be there.
  async status(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { imageSearchEnabled: true } });
    return { enabled: org.imageSearchEnabled && this.provider.available, source: 'Pixabay' };
  }

  private async assertOn(orgId: string) {
    if (!(await this.status(orgId)).enabled) throw new ForbiddenException('Picture search is switched off for this company');
  }

  async search(orgId: string, query: string, kind: PictureKind, wide: boolean) {
    await this.assertOn(orgId);
    try {
      return await this.provider.search(query, kind, wide);
    } catch {
      throw apiError(502, 'pictures_unavailable', 'The picture service did not answer. Try again.');
    }
  }

  // Downloads the picture to our own storage, so learners never load anything from the picture service.
  async pick(ability: AppAbility, orgId: string, dto: PickPictureDto) {
    await this.assertOn(orgId);
    let file;
    try {
      file = await this.provider.download(dto.id);
    } catch {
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
