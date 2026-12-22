// The real MailService pulls in BullMQ (ESM), which Jest cannot load; the service only needs `send`.
jest.mock('../mail/mail.service', () => ({ MailService: class {} }));

import { ContactService } from './contact.service';
import type { ContactRequestDto } from './dto/contact-request.dto';

const dto = (over: Partial<ContactRequestDto> = {}): ContactRequestDto => ({
  name: 'Anna Beispiel',
  email: 'Anna@Example.com',
  company: 'Beispiel GmbH',
  teamSize: '50-250',
  message: 'We need GDPR training.\nhttps://evil.example/phish',
  locale: 'de',
  ...over,
});

function setup(support: string | undefined, confirmSlotFree = true) {
  const send = jest.fn().mockResolvedValue(undefined);
  const redis = { set: jest.fn().mockResolvedValue(confirmSlotFree ? 'OK' : null) };
  const config = { get: jest.fn().mockReturnValue(support) };
  const service = new ContactService(config as never, { send } as never, redis as never);
  return { service, send, redis };
}

describe('ContactService', () => {
  it('sends the request to support with reply-to, and quotes the visitor message', async () => {
    const { service, send } = setup('support@schultask.de');
    await service.submit(dto());
    const [toSupport] = send.mock.calls[0];
    expect(toSupport.to).toBe('support@schultask.de');
    expect(toSupport.replyTo).toBe('anna@example.com');
    expect(toSupport.subject).toBe('Demo request: Beispiel GmbH');
    expect(toSupport.text).toContain('> https://evil.example/phish');
    expect(toSupport.text).not.toMatch(/^https?:\/\//m);
  });

  it('confirms to the visitor in their language once per address', async () => {
    const first = setup('support@schultask.de', true);
    await first.service.submit(dto());
    expect(first.send).toHaveBeenCalledTimes(2);
    expect(first.send.mock.calls[1][0]).toMatchObject({ to: 'anna@example.com', subject: 'Wir haben Ihre Anfrage erhalten' });

    const repeat = setup('support@schultask.de', false);
    await repeat.service.submit(dto());
    expect(repeat.send).toHaveBeenCalledTimes(1);
  });

  it('ignores honeypot submissions without sending anything', async () => {
    const { service, send } = setup('support@schultask.de');
    await service.submit(dto({ website: 'http://spam.example' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses when no support address is configured, so no lead is lost silently', async () => {
    const { service, send } = setup(undefined);
    await expect(service.submit(dto())).rejects.toMatchObject({ status: 503 });
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps line breaks out of the subject', async () => {
    const { service, send } = setup('support@schultask.de');
    await service.submit(dto({ company: 'Evil\r\nBcc: x@y.z' }));
    expect(send.mock.calls[0][0].subject).toBe('Demo request: Evil Bcc: x@y.z');
  });
});
