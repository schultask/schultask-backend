import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { StorageService } from '../storage/storage.service';
import { DeleteMeDto } from './dto/delete-me.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { MeService } from './me.service';

@Controller('me')
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  get(@CurrentUser() user: CurrentUserPayload) {
    return this.me.get(user.id);
  }

  @Patch()
  @UseGuards(JwtAuthGuard)
  update(@CurrentUser() user: CurrentUserPayload, @Body() dto: UpdateMeDto) {
    return this.me.update(user.id, dto);
  }

  @Post('export')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  requestExport(@CurrentUser() user: CurrentUserPayload) {
    return this.me.requestExport(user.id);
  }

  // Reached from the emailed link, so it carries no bearer token: the
  // unguessable, expiring token in the URL is the credential.
  @Get('export/download/:token')
  async download(@Param('token') token: string, @Res() res: Response) {
    const key = await this.me.exportKeyFor(token);
    if (!key) throw new NotFoundException('Not Found');
    const ext = key.endsWith('.zip') ? 'zip' : 'json';
    res.type(ext === 'zip' ? 'application/zip' : 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="schultask-data-export.${ext}"`);
    (await this.storage.getObjectStream(key)).pipe(res);
  }

  @Delete()
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  remove(@CurrentUser() user: CurrentUserPayload, @Body() dto: DeleteMeDto) {
    return this.me.remove(user.id, dto);
  }
}
