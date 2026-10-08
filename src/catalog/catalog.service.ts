import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import { courseTreeInclude } from '../assignments/learner-activity';
import { courseCard, CourseTree } from '../assignments/learner-course';
import { CatalogQueryDto } from './dto/catalog-query.dto';

const LANGUAGE_NAME: Record<string, string> = { de: 'German', en: 'English' };
const quarterStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
};

type Actor = { id: string; orgId: string };

// The catalog is the published courses of the one catalog organization.
// "Adding" one copies it into the company's library as an editable draft; the
// original is never shared, so company separation holds.
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private catalogCourses(where: Prisma.CourseWhereInput = {}) {
    return this.prisma.course.findMany({
      where: { status: 'published', organization: { isCatalog: true }, ...where },
      orderBy: { title: 'asc' },
      include: courseTreeInclude,
    });
  }

  // For one company: which catalog courses it already copied, and how often each was assigned this quarter.
  private async companyView(orgId: string) {
    const [org, copies, assignments] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { defaultLanguage: true } }),
      this.prisma.course.findMany({ where: { orgId, copiedFromId: { not: null } }, select: { id: true, copiedFromId: true } }),
      this.prisma.assignment.findMany({
        where: { orgId, createdAt: { gte: quarterStart() }, course: { copiedFromId: { not: null } } },
        select: { course: { select: { copiedFromId: true } }, _count: { select: { targets: true } } },
      }),
    ]);
    const copied = new Map(copies.map((c) => [c.copiedFromId!, c.id]));
    const assigned = new Map<string, number>();
    for (const a of assignments) assigned.set(a.course.copiedFromId!, (assigned.get(a.course.copiedFromId!) ?? 0) + a._count.targets);
    return { defaultLanguage: org.defaultLanguage, copied, assigned };
  }

  private item(course: CourseTree, view: Awaited<ReturnType<CatalogService['companyView']>>) {
    const hasLanguage = course.languages.includes(view.defaultLanguage);
    const licensed = view.copied.has(course.id);
    return {
      id: course.id,
      orgId: null,
      title: course.title,
      description: course.description,
      status: course.status,
      aiGenerated: course.aiGenerated,
      thumbnailKey: course.thumbnailKey,
      createdBy: course.createdBy,
      createdAt: course.createdAt.toISOString(),
      updatedAt: course.updatedAt.toISOString(),
      ...courseCard(course),
      summary: course.description ?? '',
      topics: course.topicTags,
      tier: 'included' as const,
      license: {
        state: licensed ? ('licensed' as const) : hasLanguage ? ('available' as const) : ('unavailable' as const),
        requestedAt: null,
        unavailableReason:
          licensed || hasLanguage
            ? null
            : `Only ${course.languages.map((l) => LANGUAGE_NAME[l] ?? l).join(' and ')} so far. Your company default is ${LANGUAGE_NAME[view.defaultLanguage] ?? view.defaultLanguage}.`,
      },
      assignedThisQuarter: view.assigned.get(course.id) ?? 0,
      // FA1.3.3: license terms and review date on every entry (not in the mock yet).
      licenseTerms: course.licenseTerms,
      reviewedOn: course.reviewedOn ? course.reviewedOn.toISOString().slice(0, 10) : null,
      copiedCourseId: view.copied.get(course.id) ?? null,
    };
  }

  private detail(course: CourseTree, view: Awaited<ReturnType<CatalogService['companyView']>>) {
    return {
      ...this.item(course, view),
      outcomes: course.learningOutcomes,
      modules: course.modules.map((m) => ({
        title: m.title,
        summary: m.lessons.map((l) => l.title).join(', '),
        durationMinutes: m.lessons.reduce((sum, l) => sum + l.durationMinutes, 0),
      })),
    };
  }

  async list(orgId: string, query: CatalogQueryDto) {
    const [courses, view] = await Promise.all([this.catalogCourses(), this.companyView(orgId)]);
    const q = query.q?.trim().toLowerCase();
    const all = courses.map((c) => ({ course: c, item: this.item(c, view) }));
    const items = all.filter(
      ({ course, item }) =>
        (!q || `${course.title} ${course.description ?? ''} ${course.topicTags.join(' ')}`.toLowerCase().includes(q)) &&
        (!query.category || course.category === query.category) &&
        (!query.language || course.languages.includes(query.language)) &&
        (!query.maxMinutes || item.durationMinutes <= query.maxMinutes),
    );
    const filtered = Boolean(q || query.category || query.language || query.maxMinutes);
    const top = [...items].sort((a, b) => b.item.assignedThisQuarter - a.item.assignedThisQuarter)[0];
    return {
      licensedCount: all.filter((c) => c.item.license.state === 'licensed').length,
      totalCount: items.length,
      featured: !filtered && top && top.item.assignedThisQuarter > 0 ? this.detail(top.course, view) : null,
      items: items.map((c) => c.item),
      availableLanguages: [...new Set(courses.flatMap((c) => c.languages))].sort(),
    };
  }

  async get(orgId: string, id: string) {
    const [courses, view] = await Promise.all([this.catalogCourses({ id }), this.companyView(orgId)]);
    if (courses.length === 0) throw new NotFoundException('Course not found');
    return this.detail(courses[0], view);
  }

  async addCopy(actor: Actor, catalogId: string) {
    const [source] = await this.catalogCourses({ id: catalogId });
    if (!source) throw new NotFoundException('Course not found');
    const view = await this.companyView(actor.orgId);
    if (view.copied.has(catalogId)) return { courseId: catalogId, state: 'licensed' as const, copiedCourseId: view.copied.get(catalogId)! };
    if (!source.languages.includes(view.defaultLanguage)) {
      throw apiError(409, 'language_unavailable', this.item(source, view).license.unavailableReason!);
    }

    try {
      const copy = await this.prisma.course.create({
        data: {
          orgId: actor.orgId,
          createdBy: actor.id,
          copiedFromId: source.id,
          title: source.title,
          description: source.description,
          category: source.category,
          difficulty: source.difficulty,
          languages: source.languages,
          topicTags: source.topicTags,
          learningOutcomes: source.learningOutcomes,
          certificateValidMonths: source.certificateValidMonths,
          modules: {
            create: source.modules.map((m) => ({
              title: m.title,
              sortOrder: m.sortOrder,
              lessons: {
                create: m.lessons.map((l) => ({
                  title: l.title,
                  sortOrder: l.sortOrder,
                  durationMinutes: l.durationMinutes,
                  required: l.required,
                  tags: l.tags,
                  blocks: {
                    create: l.blocks.map((b) => ({
                      type: b.type,
                      contentUrl: b.contentUrl,
                      sortOrder: b.sortOrder,
                      ...(b.contentJson === null ? {} : { contentJson: b.contentJson as Prisma.InputJsonValue }),
                    })),
                  },
                })),
              },
            })),
          },
        },
      });
      await this.audit.log({ orgId: actor.orgId, userId: actor.id, action: 'course.added_from_catalog', objectType: 'course', objectId: copy.id, details: { catalogCourseId: source.id, title: source.title } });
      return { courseId: catalogId, state: 'licensed' as const, copiedCourseId: copy.id };
    } catch (err) {
      // Two clicks at once: the second copy hits the unique (company, source) key.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await this.prisma.course.findFirstOrThrow({ where: { orgId: actor.orgId, copiedFromId: catalogId }, select: { id: true } });
        return { courseId: catalogId, state: 'licensed' as const, copiedCourseId: existing.id };
      }
      throw err;
    }
  }
}
