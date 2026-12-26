import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { CourseStatus } from '@prisma/client';
import { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { apiError } from '../common/api-error';

type State = { status: CourseStatus; learnerStartedAt: Date | null };

export function assertUnlocked(course: Pick<State, 'learnerStartedAt'>) {
  if (course.learnerStartedAt) {
    throw apiError(HttpStatus.CONFLICT, 'course_locked', 'You cannot edit this course because learners have started it. Make a copy to change it.');
  }
}

// The AI author works on drafts only. AI output is never published by itself (FA1.2.5).
export function assertAiAllowed(course: State) {
  if (course.status !== CourseStatus.draft) {
    throw apiError(HttpStatus.CONFLICT, 'course_published', 'The AI author works on draft courses only.');
  }
  assertUnlocked(course);
}

// Guards every author write to a course that learners started. The course comes from the route: courseId, moduleId or id.
// Reads stay open. A course of another company passes here and gets its 404 from the service.
@Injectable()
export class CourseLockGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user: { orgId: string } }>();
    // The author's preview answers a practice block and writes nothing.
    if (req.method === 'GET' || req.path.endsWith('/practice-answer')) return true;
    const params = req.params as Record<string, string>;
    // The repeat interval is a training setting, not course content.
    if (req.method === 'PATCH' && params.id && Object.keys(req.body ?? {}).join() === 'repeatEveryMonths') return true;
    const courseId = params.courseId ?? params.id;
    const course = await this.prisma.course.findFirst({
      where: { orgId: req.user.orgId, ...(courseId ? { id: courseId } : { modules: { some: { id: params.moduleId } } }) },
      select: { learnerStartedAt: true },
    });
    if (course) assertUnlocked(course);
    return true;
  }
}
