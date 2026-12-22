import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { apiError } from '../common/api-error';

export type PasswordCheckReason = 'too_short' | 'too_common' | 'breached';

const MIN_LENGTH = 10;
const HIBP_TIMEOUT_MS = 1500;

// A short offline floor so the most guessed passwords are rejected even when
// the breach lookup is unreachable. Breach coverage proper comes from HIBP.
const COMMON_PASSWORDS = new Set([
  'password123', 'password1234', '1234567890', '12345678910', '123456789012',
  'qwertyuiop', 'qwerty12345', 'qwerty123456', 'iloveyou123', 'letmein1234',
  'welcome1234', 'administrator', 'passw0rd123', 'abcdefghij', 'abc1234567',
  'changeme123', 'trustno1234', 'football123', 'baseball123', 'superman123',
  'schultask123', '1q2w3e4r5t', '0123456789', 'password!23', 'monkey12345',
]);

// Length + common/breached lists only, no composition rules — NIST SP 800-63B.
@Injectable()
export class PasswordPolicyService {
  private readonly logger = new Logger(PasswordPolicyService.name);

  async check(password: string): Promise<{ ok: boolean; reason: PasswordCheckReason | null }> {
    if (password.length < MIN_LENGTH) return { ok: false, reason: 'too_short' };
    if (COMMON_PASSWORDS.has(password.toLowerCase())) return { ok: false, reason: 'too_common' };
    if (await this.isBreached(password)) return { ok: false, reason: 'breached' };
    return { ok: true, reason: null };
  }

  async assertAcceptable(password: string) {
    const result = await this.check(password);
    if (!result.ok) {
      throw apiError(HttpStatus.BAD_REQUEST, 'password_rejected', 'This password is not allowed.', {
        reason: result.reason!,
      });
    }
  }

  // Have I Been Pwned range API: only the first 5 hex chars of the SHA-1
  // leave this server (k-anonymity); the match happens here. Fails open — an
  // outage at HIBP must not block sign-ups or resets.
  private async isBreached(password: string) {
    const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
    try {
      const res = await fetch(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, {
        headers: { 'Add-Padding': 'true' },
        signal: AbortSignal.timeout(HIBP_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HIBP responded ${res.status}`);
      const suffix = sha1.slice(5);
      return (await res.text()).split('\n').some((line) => {
        const [candidate, count] = line.trim().split(':');
        return candidate === suffix && Number(count) > 0; // padded rows have count 0
      });
    } catch (err) {
      this.logger.warn(`Breach lookup skipped: ${(err as Error).message}`);
      return false;
    }
  }
}
