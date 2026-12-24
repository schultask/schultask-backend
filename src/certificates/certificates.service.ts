import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Certificate, Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { courseTreeInclude, loadLearnerActivity, streakDays } from '../assignments/learner-activity';
import { CourseTree, courseCard, isQuizContent } from '../assignments/learner-course';
import { apiError } from '../common/api-error';
import { CompanyService } from '../company/company.service';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

type CertificateStatus = 'valid' | 'expired' | 'revoked';

// Skills a completed course maps to (DigComp area names), by course category.
const SKILLS: Record<string, string> = {
  data_protection: 'Protecting personal data and privacy',
  security: 'Protecting devices and digital content',
  safety: 'Protecting health and well-being',
  ai_at_work: 'Working with AI systems responsibly',
  hr_and_law: 'Following workplace rules and regulations',
};

const isoDate = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

function lastQuizBlock(course: CourseTree) {
  const blocks = course.modules.flatMap((m) => m.lessons.flatMap((l) => l.blocks)).filter((b) => b.type === 'quiz' && isQuizContent(b.contentJson));
  return blocks.at(-1) ?? null;
}

type QuizResult = { scorePct: number; correctCount: number; totalCount: number; passed: boolean };
const asResult = (value: Prisma.JsonValue | null): QuizResult | null => {
  const v = value as Partial<QuizResult> | null;
  return v && typeof v.scorePct === 'number' ? (v as QuizResult) : null;
};

@Injectable()
export class CertificatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
    private readonly company: CompanyService,
  ) {}

  statusOf(cert: Certificate): CertificateStatus {
    if (cert.revokedAt) return 'revoked';
    if (cert.validUntil && cert.validUntil < new Date(new Date().toISOString().slice(0, 10))) return 'expired';
    return 'valid';
  }

  private verifyUrl(id: string) {
    return `${this.config.get<string>('FRONTEND_ORIGIN', 'http://localhost:3000')}/verify/${id}`;
  }

  // The certificate is the company's document, so it follows the company's language, not the reader's.
  async languageOf(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { defaultLanguage: true } });
    return org.defaultLanguage === 'de' ? ('de' as const) : ('en' as const);
  }

  async toDto(cert: Certificate) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: cert.orgId } });
    return {
      id: cert.id,
      userId: cert.userId ?? '',
      holderName: cert.holderName,
      courseId: cert.courseId,
      courseTitle: cert.courseTitle,
      courseVersion: cert.courseVersion,
      moduleCount: cert.moduleCount,
      durationMinutes: cert.durationMinutes,
      quizScorePct: cert.quizScorePct,
      completedAt: isoDate(cert.completedAt)!,
      validUntil: isoDate(cert.validUntil),
      issuedBy: { companyName: org.name, signerName: cert.signerName, signerTitle: cert.signerTitle, logoUrl: this.company.logoUrl(org) },
      verifyUrl: this.verifyUrl(cert.id),
      status: this.statusOf(cert),
    };
  }

  // Issues the certificate for a finished enrollment, once. Eligible means:
  // the enrollment is completed, every required lesson has a completion
  // event, and the course's final quiz (if any) was passed. Re-running it is
  // safe and returns the existing certificate.
  async issueIfEligible(enrollmentId: string): Promise<Certificate | null> {
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { course: { include: courseTreeInclude }, user: { include: { organization: true } } },
    });
    if (!enrollment || enrollment.status !== 'completed') return null;

    const existing = await this.prisma.certificate.findUnique({ where: { enrollmentId } });
    if (existing) return existing;

    const { course, user } = enrollment;
    const activity = await loadLearnerActivity(this.prisma, user.id, [course]);
    const lessons = course.modules.flatMap((m) => m.lessons);
    if (!lessons.filter((l) => l.required).every((l) => activity.completed.has(l.id))) return null;

    let quizScorePct: number | null = null;
    const finalQuiz = lastQuizBlock(course);
    if (finalQuiz) {
      const best = await this.bestPassedResult(user.id, finalQuiz.id, enrollment.cycleStartedAt);
      if (!best) return null;
      quizScorePct = best.scorePct;
    }

    const completedAt = enrollment.completedAt ?? new Date();
    const validUntil = course.certificateValidMonths
      ? new Date(Date.UTC(completedAt.getUTCFullYear(), completedAt.getUTCMonth() + course.certificateValidMonths, completedAt.getUTCDate()))
      : null;
    const author = await this.prisma.user.findUniqueOrThrow({ where: { id: course.createdBy }, select: { name: true } });
    const data = {
      orgId: user.orgId,
      userId: user.id,
      enrollmentId,
      holderName: user.name,
      courseId: course.id,
      courseTitle: course.title,
      courseVersion: course.version,
      moduleCount: course.modules.length,
      durationMinutes: courseCard(course).durationMinutes,
      quizScorePct,
      completedAt,
      validUntil,
      signerName: user.organization.signerName ?? author.name,
      signerTitle: user.organization.signerTitle ?? (user.organization.defaultLanguage === 'de' ? 'Kursverantwortung' : 'Course owner'),
    };

    // The id is a random 5-digit number per year (not a running counter), so
    // the public verify page cannot be walked from one certificate to the next.
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = `SCH-${completedAt.getUTCFullYear()}-${String(randomInt(0, 100000)).padStart(5, '0')}`;
      try {
        const created = await this.prisma.certificate.create({ data: { id, ...data } });
        await this.notifications.notifyCertificateReady(user.orgId, user.id, course, enrollmentId);
        return created;
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err;
        const raced = await this.prisma.certificate.findUnique({ where: { enrollmentId } });
        if (raced) return raced;
      }
    }
    throw apiError(HttpStatus.INTERNAL_SERVER_ERROR, 'certificate_id_exhausted', 'Could not issue the certificate.');
  }

  // Only passes from the learner's current run of the course count (Enrollment.cycleStartedAt).
  private async bestPassedResult(userId: string, blockId: string, since: Date) {
    const events = await this.prisma.learningEvent.findMany({
      where: { userId, verb: 'quiz_submitted', objectId: blockId, createdAt: { gte: since } },
      select: { result: true },
    });
    return events
      .map((e) => asResult(e.result))
      .filter((r): r is QuizResult => !!r && r.passed)
      .sort((a, b) => b.scorePct - a.scorePct)[0] ?? null;
  }

  async certificateIdsFor(enrollmentIds: string[]) {
    const rows = await this.prisma.certificate.findMany({ where: { enrollmentId: { in: enrollmentIds } } });
    return new Map(rows.map((c) => [c.enrollmentId!, c]));
  }

  // Owner, or an admin/manager of the same org (`canReadOrg`). Anyone else
  // gets the same 404 as an unknown id.
  async findForViewer(id: string, viewer: { id: string; orgId: string }, canReadOrg: boolean) {
    const cert = await this.prisma.certificate.findUnique({ where: { id } });
    const allowed = cert && (cert.userId === viewer.id || (canReadOrg && cert.orgId === viewer.orgId));
    if (!cert || !allowed) throw new NotFoundException('Certificate not found');
    return cert;
  }

  // With the company's public verification switched off, only signed-in
  // people from that company can open the page; everyone else sees a 404.
  async publicVerification(id: string, viewerOrgId: string | null) {
    const cert = await this.prisma.certificate.findUnique({ where: { id }, include: { organization: true } });
    if (!cert || (!cert.organization.publicCertificateVerification && viewerOrgId !== cert.orgId)) {
      throw new NotFoundException('Not Found');
    }
    return {
      id: cert.id,
      status: this.statusOf(cert),
      holderName: cert.userId ? cert.holderName : null,
      courseTitle: cert.courseTitle,
      issuedByCompany: cert.organization.name,
      completedAt: isoDate(cert.completedAt)!,
      validUntil: isoDate(cert.validUntil),
      quizScorePct: cert.quizScorePct,
      revokedReason: cert.revokedReason,
    };
  }

  // Only to colleagues in the holder's own organisation, so the share button
  // cannot be used to send mail to arbitrary addresses. The response is the
  // same whether or not the address matched.
  async share(cert: Certificate, managerEmail: string) {
    const recipient = await this.prisma.user.findFirst({
      where: { orgId: cert.orgId, email: { equals: managerEmail.trim(), mode: 'insensitive' } },
    });
    if (!recipient) return;
    await this.mail.send({
      to: recipient.email,
      subject: `${cert.holderName} shared a certificate: ${cert.courseTitle}`,
      button: 'Verify certificate',
      text: `${cert.holderName} completed "${cert.courseTitle}" and shared the certificate with you.\n\nVerify it here:\n${this.verifyUrl(cert.id)}\n`,
    });
  }

  async courseComplete(userId: string, enrollmentId: string) {
    const enrollment = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, userId },
      include: { course: { include: courseTreeInclude } },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    const cert = await this.issueIfEligible(enrollmentId);
    if (!cert) {
      throw apiError(HttpStatus.CONFLICT, 'course_not_completed', 'Finish all lessons and pass the final quiz first.');
    }

    const course = enrollment.course;
    const lessons = course.modules.flatMap((m) => m.lessons);
    const lessonIds = lessons.map((l) => l.id);
    const [activity, streak, completionEvents, quizEvents] = await Promise.all([
      loadLearnerActivity(this.prisma, userId, [course]),
      streakDays(this.prisma, userId),
      this.prisma.learningEvent.findMany({
        where: { userId, verb: 'lesson_completed', objectType: 'lesson', objectId: { in: lessonIds }, createdAt: { gte: enrollment.cycleStartedAt } },
        select: { objectId: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.learningEvent.findMany({
        where: { userId, verb: 'quiz_submitted', objectType: 'lesson_block', createdAt: { gte: enrollment.cycleStartedAt } },
        select: { objectId: true, result: true },
      }),
    ]);

    // Time spent is measured from the first open to the completion, and never counts for more than
    // the authored estimate, so a tab left open overnight does not inflate the proof.
    const openings = await this.prisma.lessonOpening.findMany({ where: { enrollmentId } });
    const seconds = new Map<string, number>();
    for (const e of completionEvents) {
      if (seconds.has(e.objectId)) continue;
      const openedAt = openings.find((o) => o.lessonId === e.objectId)?.openedAt;
      const estimate = (lessons.find((l) => l.id === e.objectId)?.durationMinutes ?? 0) * 60;
      seconds.set(e.objectId, openedAt ? Math.min(Math.max(0, (e.createdAt.getTime() - openedAt.getTime()) / 1000), estimate) : 0);
    }
    const timeSpentMinutes = Math.round([...seconds.values()].reduce((a, b) => a + b, 0) / 60);

    const bestByBlock = new Map<string, QuizResult>();
    for (const e of quizEvents) {
      const r = asResult(e.result);
      if (r?.passed && r.scorePct >= (bestByBlock.get(e.objectId)?.scorePct ?? -1)) bestByBlock.set(e.objectId, r);
    }
    const finalBlock = lastQuizBlock(course);
    const finalResult = finalBlock ? bestByBlock.get(finalBlock.id) : null;
    const finalContent = finalBlock && isQuizContent(finalBlock.contentJson) ? finalBlock.contentJson : null;

    const scoreByModule = course.modules.flatMap((m) => {
      const scores = m.lessons.flatMap((l) => l.blocks).filter((b) => b.type === 'quiz').map((b) => bestByBlock.get(b.id)?.scorePct).filter((s): s is number => s !== undefined);
      return scores.length ? [{ moduleId: m.id, title: m.title, scorePct: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) }] : [];
    });

    return {
      enrollmentId,
      courseId: course.id,
      courseTitle: course.title,
      finalQuiz: {
        scorePct: finalResult?.scorePct ?? 100,
        correctCount: finalResult?.correctCount ?? 0,
        totalCount: finalResult?.totalCount ?? 0,
        passed: true,
        passMarkPct: finalContent?.passingScorePct ?? 0,
      },
      lessonsCompleted: lessons.filter((l) => activity.completed.has(l.id)).length,
      lessonCount: lessons.length,
      timeSpentMinutes,
      streakDays: streak,
      certificate: await this.toDto(cert),
      skills: [SKILLS[course.category]],
      scoreByModule,
      upNext: await this.upNext(userId, course),
    };
  }

  // Up to three suggestions: courses assigned and still open (soonest due
  // first), then same-category courses the learner has not started, then
  // the newest other courses.
  private async upNext(userId: string, finished: CourseTree) {
    const [mine, published] = await Promise.all([
      this.prisma.enrollment.findMany({ where: { userId }, select: { courseId: true, status: true } }),
      this.prisma.course.findMany({
        where: { orgId: finished.orgId, status: 'published', id: { not: finished.id } },
        include: courseTreeInclude,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const enrolled = new Set(mine.map((e) => e.courseId));
    const summary = (c: CourseTree) => ({ id: c.id, title: c.title, description: c.description, ...courseCard(c) });

    const targets = await this.prisma.assignmentTarget.findMany({
      where: { userId, assignment: { courseId: { in: mine.filter((e) => e.status !== 'completed').map((e) => e.courseId) } } },
      select: { assignment: { select: { courseId: true, dueDate: true } } },
    });
    const dueByCourse = new Map<string, Date | null>();
    for (const { assignment } of targets) {
      const known = dueByCourse.get(assignment.courseId);
      if (known === undefined || (assignment.dueDate && (!known || assignment.dueDate < known))) dueByCourse.set(assignment.courseId, assignment.dueDate);
    }
    const assigned = published
      .filter((c) => dueByCourse.has(c.id))
      .sort((a, b) => (dueByCourse.get(a.id)?.getTime() ?? Infinity) - (dueByCourse.get(b.id)?.getTime() ?? Infinity))
      .map((c) => ({ reason: 'assigned' as const, dueDate: isoDate(dueByCourse.get(c.id) ?? null), course: summary(c) }));
    const open = published.filter((c) => !enrolled.has(c.id));
    const recommended = open
      .filter((c) => c.category === finished.category)
      .map((c) => ({ reason: 'recommended' as const, dueDate: null, course: summary(c) }));
    const recommendedIds = new Set(recommended.map((r) => r.course.id));
    const fresh = open
      .filter((c) => !recommendedIds.has(c.id))
      .map((c) => ({ reason: 'new_in_catalog' as const, dueDate: null, course: summary(c) }));
    return [...assigned, ...recommended, ...fresh].slice(0, 3);
  }
}
