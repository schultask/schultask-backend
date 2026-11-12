import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateEventDto } from './dto/create-event.dto';

@Injectable()
export class EventsService {
  constructor(private readonly prisma: PrismaService) {}

  // orgId/userId always come from the JWT (the caller), never the request
  // body — an event is a first-person record of "this user did this," and
  // accepting either field from the client would let anyone log events as
  // someone else or into another org's analytics. The course must be one the
  // caller is enrolled in, and the start is recorded once.
  async record(orgId: string, userId: string, dto: CreateEventDto) {
    const courseId = dto.objectId;
    const enrolled = await this.prisma.enrollment.findFirst({ where: { userId, courseId }, select: { id: true } });
    if (!enrolled) throw new NotFoundException('Enrollment not found');

    const known = await this.prisma.learningEvent.findFirst({ where: { userId, verb: dto.verb, objectId: courseId }, select: { id: true } });
    if (known) return;
    await this.prisma.learningEvent.create({ data: { orgId, userId, verb: dto.verb, objectType: 'course', objectId: courseId } });
  }
}
