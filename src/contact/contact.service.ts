import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { apiError } from '../common/api-error';
import { MailService } from '../mail/mail.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { ContactRequestDto } from './dto/contact-request.dto';

const CONFIRM_COOLDOWN_SECONDS = 24 * 60 * 60;

// One line only: these values end up in a subject line.
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

const CONFIRMATION = {
  en: {
    subject: 'We got your request',
    text: (name: string) => `Hi ${name},\n\nThanks for your interest in Schultask. We will get back to you within one working day to find a time for your demo.\n\nYou can reply to this email if you want to add something.`,
  },
  de: {
    subject: 'Wir haben Ihre Anfrage erhalten',
    text: (name: string) => `Hallo ${name},\n\nvielen Dank für Ihr Interesse an Schultask. Wir melden uns innerhalb eines Werktags, um einen Termin für Ihre Demo zu finden.\n\nSie können auf diese E-Mail antworten, wenn Sie etwas ergänzen möchten.`,
  },
};

// Demo and contact requests from the public landing page. Goes to SUPPORT_EMAIL; the visitor gets one short
// confirmation per address per day (so the form cannot be used to mail strangers repeatedly).
@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly mail: MailService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async submit(dto: ContactRequestDto) {
    if (dto.website) return; // bot: look successful, send nothing

    const support = this.config.get<string>('SUPPORT_EMAIL');
    if (!support) {
      // A lost lead is worse than an error the visitor can see.
      this.logger.error('SUPPORT_EMAIL is not set; a contact request was refused');
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'contact_unavailable', 'The form is unavailable right now.');
    }

    const email = dto.email.trim().toLowerCase();
    const name = oneLine(dto.name);
    const company = oneLine(dto.company);
    // Every user line is quoted with "> ", so a pasted link can never become the email's button.
    const quoted = (dto.message ?? '').trim().split('\n').map((l) => `> ${l}`).join('\n');
    const lines = [
      `${name} from ${company} asks for a demo.`,
      `Name: ${name}\nEmail: ${email}\nCompany: ${company}\nTeam size: ${dto.teamSize ?? 'not given'}\nLanguage: ${dto.locale}`,
      ...(dto.message?.trim() ? [`Message:\n${quoted}`] : []),
      'Reply to this email to answer them directly.',
    ];
    await this.mail.send({ to: support, replyTo: email, subject: `Demo request: ${company}`, text: lines.join('\n\n') });

    const first = await this.redis.set(`contact-confirm:${email}`, '1', 'EX', CONFIRM_COOLDOWN_SECONDS, 'NX');
    if (first) {
      const c = CONFIRMATION[dto.locale];
      await this.mail.send({ to: email, subject: c.subject, text: c.text(name) });
    }
  }
}
