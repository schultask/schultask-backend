import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import { createTransport, Transporter } from 'nodemailer';
import { MAIL_QUEUE } from './mail.constants';
import { renderEmail } from './email-template';
import type { MailMessage } from './mail.service';

@Processor(MAIL_QUEUE)
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);
  private readonly transport: Transporter | null;
  private readonly from: string;
  private readonly isProduction: boolean;

  constructor(config: ConfigService) {
    super();
    const smtpUrl = config.get<string>('SMTP_URL');
    this.transport = smtpUrl ? createTransport(smtpUrl) : null;
    this.from = config.get<string>('MAIL_FROM', 'Schultask <no-reply@localhost>');
    this.isProduction = config.get<string>('NODE_ENV') === 'production';
  }

  async process(job: Job<MailMessage>) {
    const { to, subject, text, button, replyTo } = job.data;
    if (this.transport) {
      await this.transport.sendMail({ from: this.from, to, replyTo, subject, text, html: renderEmail({ subject, text, button }) });
      return;
    }
    // No relay configured: print the message so links can be followed in
    // local dev. Never in production — those links are credentials, and a
    // silent "sent" that only logs would hide a missing SMTP_URL.
    if (this.isProduction) throw new Error('SMTP_URL is not set; cannot send mail');
    this.logger.log(`[dev mail] to=${to} subject="${subject}"\n${text}`);
  }
}
