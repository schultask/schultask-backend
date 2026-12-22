import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type Redis from 'ioredis';
import { rateLimit } from '../common/rate-limit';
import { REDIS_CLIENT } from '../redis/redis.module';
import { ContactService } from './contact.service';
import { ContactRequestDto } from './dto/contact-request.dto';

// Public: no login. Limited per IP because every request sends mail.
@Controller('contact')
export class ContactController {
  constructor(
    private readonly contact: ContactService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Post()
  @HttpCode(204)
  async submit(@Req() req: Request, @Body() dto: ContactRequestDto) {
    await rateLimit(this.redis, `contact:${req.ip}`, 5, 3600);
    await this.contact.submit(dto);
  }
}
