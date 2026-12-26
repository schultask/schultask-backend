import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StorageService } from '../storage/storage.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { courseTreeInclude } from '../assignments/learner-activity';
import { CoursesService } from './courses.service';
import { copyModules } from './course-tree-copy';

@Injectable()
export class CourseCopyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  // A new draft with the content, source documents and settings of a course. Learners, assignments and results stay behind.
  async copy(ability: AppAbility, actor: { id: string; orgId: string }, sourceId: string) {
    await this.courses.findCourseOrThrow(ability, sourceId, 'update');
    const source = await this.prisma.course.findUniqueOrThrow({ where: { id: sourceId }, include: { ...courseTreeInclude, sources: true } });
    const id = randomUUID();
    // Each uploaded file is copied, so that deleting it in one course does not break the other.
    // The file name stays: the SCORM export names its files from it.
    const media = async (key: string) => {
      const copy = `courses/${id}/${key.split('/').pop()}`;
      await this.storage.copyObject(key, copy);
      return copy;
    };
    const mediaKeys = new Map<string, string>();
    for (const block of source.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks))) {
      if (block.contentKey) mediaKeys.set(block.id, await media(block.contentKey));
    }

    const course = await this.prisma.course.create({
      data: {
        id,
        orgId: actor.orgId,
        createdBy: actor.id,
        title: `${source.title} (copy)`,
        description: source.description,
        aiGenerated: source.aiGenerated,
        thumbnailKey: source.thumbnailKey ? await media(source.thumbnailKey) : null,
        category: source.category,
        difficulty: source.difficulty,
        languages: source.languages,
        topicTags: source.topicTags,
        learningOutcomes: source.learningOutcomes,
        certificateValidMonths: source.certificateValidMonths,
        repeatEveryMonths: source.repeatEveryMonths,
        licenseTerms: source.licenseTerms,
        reviewedOn: source.reviewedOn,
        sources: { create: source.sources.map((s) => ({ orgId: actor.orgId, userId: actor.id, filename: s.filename, text: s.text })) },
        modules: copyModules(source.modules, mediaKeys),
      },
    });
    await this.audit.log({ orgId: actor.orgId, userId: actor.id, action: 'course.copied', objectType: 'course', objectId: course.id, details: { sourceCourseId: sourceId, title: source.title } });
    return course;
  }
}
