import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTeamDto } from './dto/create-team.dto';
import { ListUsersDto } from './dto/list-users.dto';
import { effectiveRole } from './role-name';

const PAGE_SIZE = 12;

// People and teams for the admin screens. A person row carries progress
// totals only (counts and an average), never quiz answers or per-question
// results: "your admin sees progress, never your answers".
@Injectable()
export class PeopleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async teams(orgId: string) {
    const teams = await this.prisma.team.findMany({
      where: { orgId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { memberships: { where: { user: { deletedAt: null, deactivatedAt: null } } } } } },
    });
    return teams.map((t) => ({ id: t.id, name: t.name, memberCount: t._count.memberships }));
  }

  async createTeam(orgId: string, dto: CreateTeamDto) {
    const name = dto.name.trim();
    try {
      const team = await this.prisma.team.create({ data: { orgId, name } });
      return { id: team.id, name: team.name, memberCount: 0 };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A team with this name already exists');
      }
      throw err;
    }
  }

  // Active people first (by name), then pending invites, paged as one list.
  async list(orgId: string, query: ListUsersDto, namedResults: boolean) {
    const page = query.page ?? 1;
    const q = query.q?.trim();
    const offset = (page - 1) * PAGE_SIZE;

    const userWhere: Prisma.UserWhereInput = {
      orgId,
      deletedAt: null,
      ...(query.teamId && { teamMemberships: { some: { teamId: query.teamId } } }),
      ...(query.role && { userRoles: { some: { role: { OR: [{ name: query.role, orgId: null }, { baseRole: query.role }] } } } }),
      ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] }),
    };
    const inviteWhere: Prisma.InviteWhereInput = {
      orgId,
      acceptedAt: null,
      expiresAt: { gt: new Date() },
      ...(query.teamId && { teamId: query.teamId }),
      ...(query.role && { role: query.role }),
      ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] }),
    };

    const [userTotal, inviteTotal, teamsTotal] = await Promise.all([
      this.prisma.user.count({ where: userWhere }),
      this.prisma.invite.count({ where: inviteWhere }),
      this.prisma.team.count({ where: { orgId } }),
    ]);

    const users = await this.prisma.user.findMany({
      where: userWhere,
      orderBy: { name: 'asc' },
      skip: Math.min(offset, userTotal),
      take: PAGE_SIZE,
      select: { id: true, name: true, email: true, deactivatedAt: true, teamMemberships: { select: { team: { select: { id: true, name: true } } }, orderBy: { team: { name: 'asc' } } }, userRoles: { select: { role: { select: { id: true, name: true, baseRole: true } } } } },
    });
    const inviteSlots = PAGE_SIZE - users.length;
    const invites =
      inviteSlots > 0
        ? await this.prisma.invite.findMany({
            where: inviteWhere,
            orderBy: { email: 'asc' },
            skip: Math.max(offset - userTotal, 0),
            take: inviteSlots,
            include: { team: { select: { id: true, name: true } } },
          })
        : [];

    const ids = users.map((u) => u.id);
    const [targets, enrollments, activity] = await Promise.all([
      this.prisma.assignmentTarget.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true } }),
      this.prisma.enrollment.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _avg: { progressPct: true } }),
      this.prisma.learningEvent.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _max: { createdAt: true } }),
    ]);
    const assigned = new Map(targets.map((t) => [t.userId, t._count._all]));
    const progress = new Map(enrollments.map((e) => [e.userId, e._avg.progressPct]));
    const lastActive = new Map(activity.map((a) => [a.userId, a._max.createdAt]));

    return {
      items: [
        ...users.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: effectiveRole(u.userRoles.map((ur) => ur.role)),
          customRole: u.userRoles.map((ur) => ur.role).filter((r) => r.baseRole).map((r) => ({ id: r.id, name: r.name }))[0] ?? null,
          team: u.teamMemberships[0]?.team ?? null, // the person's first team by name; all teams: GET /users/:id/teams
          assignedCount: assigned.get(u.id) ?? 0,
          // Individual results are for people allowed to see named results (FA3.2.5).
          avgProgressPct: !namedResults || progress.get(u.id) == null ? null : Math.round(progress.get(u.id)!),
          lastActiveAt: namedResults ? (lastActive.get(u.id)?.toISOString() ?? null) : null,
          status: u.deactivatedAt ? ('deactivated' as const) : ('active' as const),
        })),
        ...invites.map((i) => ({
          id: i.id,
          name: i.name ?? i.email,
          email: i.email,
          role: i.role as 'manager' | 'learner',
          customRole: null,
          team: i.team,
          assignedCount: 0,
          avgProgressPct: null,
          lastActiveAt: null,
          status: 'invited' as const,
        })),
      ],
      total: userTotal + inviteTotal,
      page,
      pageSize: PAGE_SIZE,
      teamsTotal,
    };
  }

  // All teams of one person (a person can be in several).
  async teamsOf(orgId: string, userId: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, orgId, deletedAt: null }, select: { id: true } });
    if (!user) throw new NotFoundException('User not found');
    const rows = await this.prisma.teamMember.findMany({ where: { userId }, include: { team: true }, orderBy: { team: { name: 'asc' } } });
    return rows.map((r) => ({ id: r.team.id, name: r.team.name }));
  }

  // Replaces the person's teams with exactly these.
  async setTeams(orgId: string, actorId: string, userId: string, teamIds: string[]) {
    const ids = [...new Set(teamIds)];
    const [user, known] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: userId, orgId, deletedAt: null }, select: { id: true } }),
      this.prisma.team.count({ where: { id: { in: ids }, orgId } }),
    ]);
    if (!user) throw new NotFoundException('User not found');
    if (known !== ids.length) throw new BadRequestException('One or more teams are invalid for this organization');
    await this.prisma.$transaction([
      this.prisma.teamMember.deleteMany({ where: { userId } }),
      this.prisma.teamMember.createMany({ data: ids.map((teamId) => ({ teamId, userId })) }),
    ]);
    await this.audit.log({ orgId, userId: actorId, action: 'user.teams_changed', objectType: 'user', objectId: userId, details: { teamIds: ids } });
    return this.teamsOf(orgId, userId);
  }
}
