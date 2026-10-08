import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { CatalogService } from './catalog.service';
import { CatalogQueryDto } from './dto/catalog-query.dto';
import { AddLicenseDto } from './dto/add-license.dto';

@Controller()
@UseGuards(JwtAuthGuard, AbilityGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('catalog')
  @CheckAbility('create', 'Course')
  list(@CurrentUser() user: CurrentUserPayload, @Query() query: CatalogQueryDto) {
    return this.catalog.list(user.orgId, query);
  }

  @Get('catalog/:id')
  @CheckAbility('create', 'Course')
  get(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.catalog.get(user.orgId, id);
  }

  // "Add to my courses": copies the catalog course into the company's library as a draft.
  @Post('licenses')
  @HttpCode(201)
  @CheckAbility('create', 'Course')
  add(@CurrentUser() user: CurrentUserPayload, @Body() dto: AddLicenseDto) {
    return this.catalog.addCopy(user, dto.courseId);
  }
}
