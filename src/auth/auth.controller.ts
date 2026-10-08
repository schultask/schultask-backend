import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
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
  ) {}

  @Post('signup')
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Body() dto: RefreshDto) {
    return this.auth.logout(dto.refreshToken);
  }

  @Post('magic-link')
  @HttpCode(200)
  magicLink(@Body() dto: EmailDto) {
    return this.auth.requestMagicLink(dto.email);
  }

  @Post('magic-link/verify')
  @HttpCode(200)
  verifyMagicLink(@Body() dto: TokenDto) {
    return this.auth.verifyMagicLink(dto.token);
  }

  @Post('forgot')
  @HttpCode(200)
  forgot(@Body() dto: EmailDto) {
    return this.auth.requestPasswordReset(dto.email);
  }

  @Get('reset/:token')
  resetStatus(@Param('token') token: string) {
    return this.auth.resetTokenStatus(token);
  }

  @Post('reset')
  @HttpCode(200)
  reset(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  @Post('password-check')
  @HttpCode(200)
  passwordCheck(@Body() dto: PasswordCheckDto) {
    return this.auth.checkPassword(dto.password);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: CurrentUserPayload) {
    const { passwordHash, ...rest } = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { userRoles: { include: { role: true } } },
    });
    return rest;
  }
}
