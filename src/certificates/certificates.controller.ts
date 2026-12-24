import { Body, Controller, Get, HttpCode, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Inject } from '@nestjs/common';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { NamedResultsService } from '../company/named-results.service';
import { rateLimit } from '../common/rate-limit';
import { REDIS_CLIENT } from '../redis/redis.module';
import { renderCertificatePdf } from './certificate-pdf';
import { CertificatesService } from './certificates.service';
import { ShareCertificateDto } from './dto/share-certificate.dto';

@Controller()
export class CertificatesController {
  constructor(
    private readonly certificates: CertificatesService,
    private readonly named: NamedResultsService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get('enrollments/:id/complete')
  @UseGuards(JwtAuthGuard)
  complete(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.certificates.courseComplete(user.id, id);
  }

  @Get('certificates/:id')
  @UseGuards(JwtAuthGuard)
  async findOne(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.certificates.toDto(await this.viewable(user, id));
  }

  @Get('certificates/:id/pdf')
  @UseGuards(JwtAuthGuard)
  async pdf(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Res() res: Response) {
    const cert = await this.viewable(user, id);
    const dto = await this.certificates.toDto(cert);
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${cert.id}.pdf"`);
    renderCertificatePdf(dto, await this.certificates.languageOf(cert.orgId)).pipe(res);
  }

  @Post('certificates/:id/share')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async share(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: ShareCertificateDto) {
    await rateLimit(this.redis, `cert-share:${user.id}`, 10, 3600);
    const cert = await this.certificates.findForViewer(id, user, false);
    await this.certificates.share(cert, dto.managerEmail);
  }

  // Public, no login. Rate-limited per address so it cannot be used to try
  // certificate ids in bulk.
  @Get('verify/:id')
  async verify(@Param('id') id: string, @Req() req: Request) {
    await rateLimit(this.redis, `verify:${req.ip}`, 60, 60);
    return this.certificates.publicVerification(id, await this.viewerOrgId(req));
  }

  // Optional sign-in on a public route: a valid bearer token names the viewer's org.
  private async viewerOrgId(req: Request) {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    try {
      const payload = await this.jwt.verifyAsync<{ orgId: string }>(header.slice(7), { secret: this.config.getOrThrow<string>('JWT_SECRET') });
      return payload.orgId;
    } catch {
      return null;
    }
  }

  private async viewable(user: CurrentUserPayload, id: string) {
    return this.certificates.findForViewer(id, user, await this.named.canSee(user.id, user.orgId));
  }
}
