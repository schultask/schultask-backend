import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type Redis from 'ioredis';
import { rateLimit } from '../common/rate-limit';
import { REDIS_CLIENT } from '../redis/redis.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';
import { EmailDto } from './dto/email.dto';
import { TokenDto } from './dto/token.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { PasswordCheckDto } from './dto/password-check.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CurrentUser, CurrentUserPayload } from './current-user.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  // Per-IP fixed window. Limits are generous for a shared office address and
  // tight for anything that sends mail or guesses secrets.
  private limit(req: Request, name: string, limit: number, windowSeconds: number) {
    return rateLimit(this.redis, `auth:${name}:${req.ip}`, limit, windowSeconds);
  }

  @Post('signup')
  async signup(@Req() req: Request, @Body() dto: SignupDto) {
    await this.limit(req, 'signup', 10, 3600);
    return this.auth.signup(dto);
  }

  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Body() dto: LoginDto) {
    await this.limit(req, 'login', 30, 900);
    return this.auth.login(dto, req.ip ?? 'unknown');
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Body() dto: RefreshDto) {
    await this.limit(req, 'refresh', 60, 60);
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Body() dto: RefreshDto) {
    return this.auth.logout(dto.refreshToken);
  }

  @Post('magic-link')
  @HttpCode(200)
  async magicLink(@Req() req: Request, @Body() dto: EmailDto) {
    await this.limit(req, 'link-request', 10, 3600);
    return this.auth.requestMagicLink(dto.email);
  }

  @Post('magic-link/verify')
  @HttpCode(200)
  async verifyMagicLink(@Req() req: Request, @Body() dto: TokenDto) {
    await this.limit(req, 'token-use', 30, 900);
    return this.auth.verifyMagicLink(dto.token);
  }

  @Post('forgot')
  @HttpCode(200)
  async forgot(@Req() req: Request, @Body() dto: EmailDto) {
    await this.limit(req, 'link-request', 10, 3600);
    return this.auth.requestPasswordReset(dto.email);
  }

  @Get('reset/:token')
  async resetStatus(@Req() req: Request, @Param('token') token: string) {
    await this.limit(req, 'token-use', 30, 900);
    return this.auth.resetTokenStatus(token);
  }

  @Post('reset')
  @HttpCode(200)
  async reset(@Req() req: Request, @Body() dto: ResetPasswordDto) {
    await this.limit(req, 'token-use', 30, 900);
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @Post('password-check')
  @HttpCode(200)
  async passwordCheck(@Req() req: Request, @Body() dto: PasswordCheckDto) {
    await this.limit(req, 'password-check', 60, 60);
    return this.auth.checkPassword(dto.password);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: CurrentUserPayload) {
    const { passwordHash, ...rest } = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { userRoles: { include: { role: true } } },
    });
    // The company owner is the one person who sees billing, so the app needs to know who that is.
    const org = await this.prisma.organization.findUnique({ where: { id: user.orgId }, select: { ownerId: true } });
    return { ...rest, isOwner: org?.ownerId === user.id };
  }
}
