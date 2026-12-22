import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { MAIL_QUEUE } from './mail.constants';

// `button` is the label of the call-to-action button; the link itself is the URL line in `text`.
export type MailMessage = { to: string; subject: string; text: string; button?: string; replyTo?: string };

@Injectable()
export class MailService {
  constructor(@InjectQueue(MAIL_QUEUE) private readonly queue: Queue<MailMessage>) {}

  // Queued so a slow or down SMTP relay never blocks a request, and BullMQ
  // retries transient failures.
  async send(message: MailMessage) {
    await this.queue.add('send', message, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
      removeOnFail: 100,
    });
  }
}
