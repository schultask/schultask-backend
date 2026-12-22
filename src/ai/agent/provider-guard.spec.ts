import { ProviderGuard, ProviderUnavailableError } from './provider-guard';

const fail = () => Promise.reject(new Error('down'));

describe('ProviderGuard', () => {
  it('opens after repeated failures, refuses fast, then tries again later', async () => {
    let now = 0;
    const guard = new ProviderGuard({ maxConcurrent: 4, failureThreshold: 3, openForMs: 1000, now: () => now });
    for (let i = 0; i < 3; i++) await expect(guard.run(fail)).rejects.toThrow('down');
    expect(guard.isOpen).toBe(true);
    const call = jest.fn().mockResolvedValue('ok');
    await expect(guard.run(call)).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(call).not.toHaveBeenCalled();
    now = 1001;
    await expect(guard.run(call)).resolves.toBe('ok');
  });

  it('a success resets the failure count', async () => {
    const guard = new ProviderGuard({ maxConcurrent: 4, failureThreshold: 3, openForMs: 1000 });
    await expect(guard.run(fail)).rejects.toThrow();
    await expect(guard.run(fail)).rejects.toThrow();
    await guard.run(() => Promise.resolve(1));
    await expect(guard.run(fail)).rejects.toThrow();
    expect(guard.isOpen).toBe(false);
  });

  it('refuses calls beyond the concurrency limit', async () => {
    const guard = new ProviderGuard({ maxConcurrent: 1, failureThreshold: 5, openForMs: 1000 });
    let release!: () => void;
    const first = guard.run(() => new Promise<void>((resolve) => (release = resolve)));
    await expect(guard.run(() => Promise.resolve())).rejects.toBeInstanceOf(ProviderUnavailableError);
    release();
    await first;
    await expect(guard.run(() => Promise.resolve('again'))).resolves.toBe('again');
  });
});
