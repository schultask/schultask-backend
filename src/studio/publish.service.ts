import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { apiError } from '../common/api-error';
import { CoursesService } from '../courses/courses.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { PublishDto } from './dto/publish.dto';

type Actor = { id: string; orgId: string };

// Publishing, optionally followed by assigning the course right away. The
// assignment needs a published course, so the two steps cannot share one
// transaction; if the assignment fails the course goes back to draft and
// nobody is notified (notifications are sent only after the assignment exists).
@Injectable()
export class PublishService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly assignments: AssignmentsService,
    private readonly audit: AuditService,
  ) {}

  async publish(ability: AppAbility, actor: Actor, id: string, dto: PublishDto) {
    if (dto.assignNow && dto.visibility === 'teams' && !dto.teamIds?.length) {
      throw new BadRequestException('Pick at least one team');
    }
    const before = await this.courses.findCourseOrThrow(ability, id, 'publish');
    const published = await this.courses.publish(ability, actor, id);

    let emailedCount = 0;
    if (dto.assignNow) {
      try {
        const target =
          dto.visibility === 'teams'
            ? { teamIds: dto.teamIds }
            : { userIds: (await this.prisma.user.findMany({ where: { orgId: actor.orgId, deletedAt: null, deactivatedAt: null }, select: { id: true } })).map((u) => u.id) };
        const assignment = await this.assignments.create(ability, actor.orgId, actor.id, { courseId: id, dueDate: dto.dueDate, ...target });
        emailedCount = assignment.targets.length;
      } catch (err) {
        await this.prisma.course.update({ where: { id }, data: { status: before.status, publishedAt: before.publishedAt } });
        await this.audit.log({ orgId: actor.orgId, userId: actor.id, action: 'course.publish_reverted', objectType: 'course', objectId: id });
        if (err instanceof HttpException && err.getStatus() < 500) throw err;
        throw apiError(HttpStatus.INTERNAL_SERVER_ERROR, 'publish_failed', 'The course was not published. Nothing was sent.');
      }
    }
    return { courseId: id, status: 'published' as const, version: published.version, emailedCount };
  }
}
