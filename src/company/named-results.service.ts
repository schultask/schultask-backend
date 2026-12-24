import { Injectable } from '@nestjs/common';
import { CaslAbilityFactory } from '../casl/casl-ability.factory';
import { PrismaService } from '../prisma/prisma.service';

// A total over fewer people than this is treated as the results of those people.
export const MIN_GROUP_ANONYMOUS = 5;

// Results of named individuals (FA3.2.5): admins always see them; managers
// only when the company switched "managers see named results" on. Everyone
// else works with totals.
@Injectable()
export class NamedResultsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: CaslAbilityFactory,
  ) {}

  async canSee(userId: string, orgId: string) {
    const [ability, org] = await Promise.all([
      this.abilities.createForUser(userId),
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { managersSeeNamedResults: true } }),
    ]);
    return ability.can('update', 'Company') || (org.managersSeeNamedResults && ability.can('view_org', 'Analytics'));
  }
}
