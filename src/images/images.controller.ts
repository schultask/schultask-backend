import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { ImagesService } from './images.service';
import { PickPictureDto } from './pick-picture.dto';
import type { PictureKind } from './pixabay.provider';

type AbilityRequest = { ability: AppAbility };
const KINDS: PictureKind[] = ['all', 'illustration', 'vector', 'photo'];

@Controller('images')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  // Lets the editor show the "Find a picture" button only when it can work.
  @Get('status')
  @CheckAbility('update', 'Course')
  status(@CurrentUser() user: CurrentUserPayload) {
    return this.images.status(user.orgId);
  }

  @Get('search')
  @CheckAbility('update', 'Course')
  search(@CurrentUser() user: CurrentUserPayload, @Query('q') q = '', @Query('kind') kind = 'all', @Query('wide') wide?: string) {
    const query = q.trim().slice(0, 100);
    return query ? this.images.search(user.orgId, query, KINDS.includes(kind as PictureKind) ? (kind as PictureKind) : 'all', wide === '1') : [];
  }

  @Post('pick')
  @HttpCode(200)
  @CheckAbility('update', 'Course')
  pick(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Body() dto: PickPictureDto) {
    return this.images.pick(req.ability, user.orgId, dto);
  }
}
