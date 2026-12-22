// One branded HTML layout for every email. Callers still pass plain text: paragraphs are separated by
// a blank line and a line that is only a URL becomes the button. The plain text is sent along as the
// fallback body, so mail clients without HTML still get the same message.

const BRAND = '#4f47e5';
const INK = '#16161f';
const MUTED = '#6b6f7a';
const BORDER = '#e5e5f0';
const PAGE = '#f6f6fb';
const FONT = "'Poppins','Helvetica Neue',Helvetica,Arial,sans-serif";
const URL_LINE = /^https?:\/\/\S+$/;

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type EmailContent = { subject: string; text: string; button?: string };

export function renderEmail({ subject, text, button = 'Open Schultask' }: EmailContent): string {
  const blocks = text.trim().split(/\n{2,}/);
  const links: string[] = [];
  const body = blocks
    .map((block) => {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const copy = lines.filter((l) => !URL_LINE.test(l));
      const urls = lines.filter((l) => URL_LINE.test(l));
      links.push(...urls);
      const paragraph = copy.length
        ? `<p style="margin:0 0 16px;font-size:16px;line-height:26px;color:${INK};">${copy.map(escapeHtml).join('<br>')}</p>`
        : '';
      const buttons = urls
        .map(
          (url) =>
            `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td style="border-radius:10px;background:${BRAND};"><a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(button)}</a></td></tr></table>`,
        )
        .join('');
      return paragraph + buttons;
    })
    .join('');

  const fallback = links.length
    ? `<p style="margin:0;font-size:13px;line-height:20px;color:${MUTED};word-break:break-all;">If the button does not work, copy this link into your browser:<br><a href="${escapeHtml(links[0])}" style="color:${BRAND};">${escapeHtml(links[0])}</a></p>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${PAGE};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE};"><tr><td align="center" style="padding:40px 16px;">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;font-family:${FONT};">
    <tr><td style="padding:0 0 24px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;background:${BRAND};border-radius:10px;font-family:${FONT};font-size:22px;font-weight:700;color:#ffffff;line-height:40px;">S</td>
        <td style="padding-left:12px;font-family:${FONT};font-size:24px;font-weight:600;color:${INK};">Schultask</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid ${BORDER};border-radius:16px;padding:36px 32px;">
      <h1 style="margin:0 0 20px;font-family:${FONT};font-size:22px;line-height:30px;font-weight:600;color:${INK};">${escapeHtml(subject)}</h1>
      ${body}
      ${fallback}
    </td></tr>
    <tr><td style="padding:24px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};text-align:center;">
      Schultask &middot; Compliance training your team actually finishes<br>Your data is hosted in Germany.
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}
