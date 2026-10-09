import { ConflictException, HttpStatus, Injectable, InternalServerErrorException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';
import { apiError } from '../common/api-error';
import { InviteUserDto } from './dto/invite-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { effectiveRole } from './role-name';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
  ) {}

  async invite(orgId: string, actorId: string, dto: InviteUserDto) {
    const existing = await this.prisma.user.findFirst({ where: { email: dto.email } });
    if (existing) throw new ConflictException('Email already in use');

    const role = await this.prisma.role.findFirst({ where: { orgId: null, name: dto.role } });
    if (!role) {
      throw new InternalServerErrorException(
        'System roles are not seeded — run `pnpm prisma:seed` first',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { orgId, email: dto.email, name: dto.name, passwordHash },
      });
      await tx.userRole.create({ data: { userId: created.id, roleId: role.id } });
      return created;
    });

    await this.audit.log({ orgId, userId: actorId, action: 'user.created', objectType: 'user', objectId: user.id, details: { role: dto.role } });
    const { passwordHash: _passwordHash, ...rest } = user;
    return rest;
  }

  async update(orgId: string, actorId: string, id: string, dto: UpdateUserDto) {
    if (dto.role && dto.roleId) throw apiError(HttpStatus.BAD_REQUEST, 'role_and_role_id', 'Send either role or roleId, not both.');
    const user = await this.find(orgId, id);
    const newRole = dto.roleId
      ? await this.prisma.role.findFirst({ where: { id: dto.roleId, orgId } })
      : dto.role && (await this.prisma.role.findFirstOrThrow({ where: { orgId: null, name: dto.role } }));
    if (newRole === null) throw apiError(HttpStatus.NOT_FOUND, 'role_not_found', 'Role not found.');

    if (newRole && !user.roleIds.includes(newRole.id)) {
      // Making or unmaking an administrator is for administrators only, so a
      // custom role with "edit users" cannot be used to take over the company.
      if (newRole.name === 'admin' || user.role === 'admin') await this.assertActorIsAdmin(actorId);
      if (user.role === 'admin') await this.assertNotLastAdmin(orgId, id);
      await this.prisma.$transaction([
        this.prisma.userRole.deleteMany({ where: { userId: id } }),
        this.prisma.userRole.create({ data: { userId: id, roleId: newRole.id } }),
      ]);
      await this.audit.log({ orgId, userId: actorId, action: 'user.role_changed', objectType: 'user', objectId: id, details: { from: user.role, to: newRole.name } });
    }
    if (dto.name !== undefined && dto.name.trim() !== user.name) {
      await this.prisma.user.update({ where: { id }, data: { name: dto.name.trim() } });
      await this.audit.log({ orgId, userId: actorId, action: 'user.updated', objectType: 'user', objectId: id });
    }
  }

  async deactivate(orgId: string, actorId: string, id: string) {
    const user = await this.find(orgId, id);
    await this.assertRemovable(orgId, actorId, user);
    if (user.deactivatedAt) return;
    await this.prisma.user.update({ where: { id }, data: { deactivatedAt: new Date() } });
    await this.sessions.revokeAll(id);
    await this.audit.log({ orgId, userId: actorId, action: 'user.deactivated', objectType: 'user', objectId: id });
  }

  async reactivate(orgId: string, actorId: string, id: string) {
    const user = await this.find(orgId, id);
    if (!user.deactivatedAt) return;
    await this.prisma.user.update({ where: { id }, data: { deactivatedAt: null } });
    await this.audit.log({ orgId, userId: actorId, action: 'user.reactivated', objectType: 'user', objectId: id });
  }

  // Same soft delete as "delete my account": the row is purged after 30 days.
  async remove(orgId: string, actorId: string, id: string) {
    const user = await this.find(orgId, id);
    await this.assertRemovable(orgId, actorId, user);
    await this.prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.sessions.revokeAll(id);
    await this.audit.log({ orgId, userId: actorId, action: 'user.deleted', objectType: 'user', objectId: id, details: { by: 'admin' } });
  }

  private async find(orgId: string, id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, orgId, deletedAt: null },
      select: { id: true, name: true, deactivatedAt: true, userRoles: { select: { role: { select: { id: true, name: true, baseRole: true } } } }, ownedOrgs: { select: { id: true } } },
    });
    if (!user) throw apiError(HttpStatus.NOT_FOUND, 'user_not_found', 'User not found.');
    return { ...user, role: effectiveRole(user.userRoles.map((r) => r.role)), roleIds: user.userRoles.map((r) => r.role.id) };
  }

  private async assertRemovable(orgId: string, actorId: string, user: { id: string; role: string; ownedOrgs: unknown[] }) {
    if (user.id === actorId) throw apiError(HttpStatus.CONFLICT, 'cannot_change_self', 'You cannot do this to your own account.');
    if (user.ownedOrgs.length) throw apiError(HttpStatus.CONFLICT, 'company_owner', 'The company owner cannot be switched off or deleted.');
    if (user.role === 'admin') {
      await this.assertActorIsAdmin(actorId);
      await this.assertNotLastAdmin(orgId, user.id);
    }
  }

  private async assertActorIsAdmin(actorId: string) {
    const admin = await this.prisma.userRole.count({ where: { userId: actorId, role: { name: 'admin', orgId: null } } });
    if (!admin) throw apiError(HttpStatus.FORBIDDEN, 'admin_only', 'Only an administrator can do this.');
  }

  private async assertNotLastAdmin(orgId: string, id: string) {
    const others = await this.prisma.user.count({
      where: { orgId, id: { not: id }, deletedAt: null, deactivatedAt: null, userRoles: { some: { role: { name: 'admin', orgId: null } } } },
    });
    if (others === 0) throw apiError(HttpStatus.CONFLICT, 'last_admin', 'The company needs at least one active administrator.');
  }
}
