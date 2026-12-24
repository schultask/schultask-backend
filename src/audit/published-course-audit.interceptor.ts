import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from './audit.service';

// Every successful change to the content of a PUBLISHED course (modules,
// lessons, blocks) counts the course version up and leaves an audit entry. Drafts are not logged: they change
// with every autosave.
@Injectable()
export class PublishedCourseAuditInterceptor implements NestInterceptor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { user?: { id: string; orgId: string } }>();
    if (req.method === 'GET' || !req.user) return next.handle();
    const user = req.user;
    return next.handle().pipe(
      tap(() => {
        void this.record(req, user);
      }),
    );
  }

  private async record(req: Request, user: { id: string; orgId: string }) {
    const params = req.params as Record<string, string>;
    const courseId = params.courseId ?? (params.moduleId ? (await this.prisma.module.findUnique({ where: { id: params.moduleId }, select: { courseId: true } }))?.courseId : undefined);
    if (!courseId) return;
    const course = await this.prisma.course.findFirst({ where: { id: courseId, orgId: user.orgId, status: 'published' }, select: { id: true } });
    if (!course) return;
    // Certificates and acknowledgements name the version, so each content change must count it up.
    await this.prisma.course.update({ where: { id: course.id }, data: { version: { increment: 1 } } });
    await this.audit.log({
      orgId: user.orgId,
      userId: user.id,
      action: 'course.content_changed',
      objectType: 'course',
      objectId: course.id,
      details: { method: req.method, route: String(req.route?.path ?? req.path) },
    });
  }
}
