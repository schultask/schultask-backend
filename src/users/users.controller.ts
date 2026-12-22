import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { accessibleBy } from '@casl/prisma';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { UsersService } from './users.service';
import { InviteUserDto } from './dto/invite-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateTeamDto } from './dto/create-team.dto';
import { SetTeamsDto } from './dto/set-teams.dto';
import { ListUsersDto } from './dto/list-users.dto';
import { PeopleService } from './people.service';
import { NamedResultsService } from '../company/named-results.service';

@Controller()
@UseGuards(JwtAuthGuard, AbilityGuard)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly people: PeopleService,
    private readonly named: NamedResultsService,
  ) {}

  // Org-scoping proof: the `read`/`User` ability carries `{ orgId }` as a
  // condition (see CaslAbilityFactory), and accessibleBy() turns that
  // straight into this query's Prisma `where` — the same CASL check that
  // gates access to the endpoint is what scopes the rows it returns.
  @Get('users')
  @CheckAbility('read', 'User')
  async findAll(
    @Req() req: { ability: AppAbility },
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: ListUsersDto,
  ) {
    if (query.page !== undefined || query.q || query.teamId || query.role) return this.people.list(user.orgId, query, await this.named.canSee(user.id, user.orgId));
    return this.prisma.user.findMany({
      where: accessibleBy(req.ability, 'read').User,
      select: { id: true, name: true, email: true, createdAt: true },
    });
  }

  @Post('users')
  @CheckAbility('invite', 'User')
  invite(@CurrentUser() user: CurrentUserPayload, @Body() dto: InviteUserDto) {
    return this.users.invite(user.orgId, user.id, dto);
  }

  @Patch('users/:id')
  @HttpCode(204)
  @CheckAbility('update', 'User')
  update(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.users.update(user.orgId, user.id, id, dto);
  }

  @Post('users/:id/deactivate')
  @HttpCode(204)
  @CheckAbility('update', 'User')
  deactivate(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.users.deactivate(user.orgId, user.id, id);
  }

  @Post('users/:id/reactivate')
  @HttpCode(204)
  @CheckAbility('update', 'User')
  reactivate(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.users.reactivate(user.orgId, user.id, id);
  }

  @Delete('users/:id')
  @HttpCode(204)
  @CheckAbility('delete', 'User')
  remove(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.users.remove(user.orgId, user.id, id);
  }

  @Get('teams')
  @CheckAbility('read', 'User')
  teams(@CurrentUser() user: CurrentUserPayload) {
    return this.people.teams(user.orgId);
  }

  @Post('teams')
  @CheckAbility('invite', 'User')
  createTeam(@CurrentUser() user: CurrentUserPayload, @Body() dto: CreateTeamDto) {
    return this.people.createTeam(user.orgId, dto);
  }

  @Get('users/:id/teams')
  @CheckAbility('read', 'User')
  userTeams(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.people.teamsOf(user.orgId, id);
  }

  @Put('users/:id/teams')
  @CheckAbility('update', 'User')
  setUserTeams(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: SetTeamsDto) {
    return this.people.setTeams(user.orgId, user.id, id, dto.teamIds);
  }
}
