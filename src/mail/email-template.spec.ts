import { renderEmail } from './email-template';

describe('renderEmail', () => {
  it('turns a lone URL line into a button and keeps the copy as paragraphs', () => {
    const html = renderEmail({
      subject: 'Reset your Schultask password',
      text: 'Use this link to choose a new password.\n\nhttps://schultask.de/reset-password/abc\n\nIf you did not ask for it, ignore this email.',
      button: 'Reset password',
    });
    expect(html).toContain('>Reset password</a>');
    expect(html).toContain('href="https://schultask.de/reset-password/abc"');
    expect(html).toContain('Use this link to choose a new password.');
    expect(html).toContain('ignore this email.');
  });

  it('escapes user-controlled text', () => {
    const html = renderEmail({ subject: 'x', text: '<script>alert(1)</script> "Course" & more\n\nhttps://a.b/c' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp; more');
  });

  it('renders a message with no link and without a button', () => {
    const html = renderEmail({ subject: 'Seat request', text: 'Please add 5 seats.' });
    expect(html).toContain('Please add 5 seats.');
    expect(html).not.toContain('If the button does not work');
  });
});
