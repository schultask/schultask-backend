import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { CreateInvitesDto } from './dto/create-invites.dto';
import { InvitesService } from './invites.service';
import { InvitesImportService, MAX_IMPORT_BYTES } from './invites-import.service';

@Controller('invites')
export class InvitesController {
  constructor(
    private readonly invites: InvitesService,
    private readonly importer: InvitesImportService,
  ) {}

  @Post()
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('invite', 'User')
  create(@CurrentUser() user: CurrentUserPayload, @Body() dto: CreateInvitesDto) {
    return this.invites.create(user.orgId, user.id, dto);
  }

  @Post('import')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('invite', 'User')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES * 2 } }))
  import(@CurrentUser() user: CurrentUserPayload, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.importer.import(user.orgId, user.id, file);
  }

  @Get(':token')
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @Post(':token/accept')
  @HttpCode(200)
  accept(@Param('token') token: string, @Body() dto: AcceptInviteDto) {
    return this.invites.accept(token, dto);
  }
}
