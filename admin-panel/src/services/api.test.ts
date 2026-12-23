import { afterEach, describe, expect, it, vi } from 'vitest';
import { rescueApi } from './api';

describe('session API client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.cookie = 'csrftoken=; Max-Age=0';
  });

  it('aborts a stalled incident list and lets the caller retry', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementationOnce((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })).mockResolvedValueOnce(new Response('[]'));
    vi.stubGlobal('fetch', fetchMock);

    const stalled = rescueApi.listAlerts();
    const rejected = expect(stalled).rejects.toThrow('טעינת האירועים ארכה זמן רב מדי');
    await vi.advanceTimersByTimeAsync(20000);
    await rejected;
    await expect(rescueApi.listAlerts()).resolves.toEqual([]);
  });

  it('uses the shared authenticated request path for session operations', async () => {
    document.cookie = 'csrftoken=csrf%20token';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: false, user: null })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        authenticated: true,
        user: { id: 1, username: 'dispatcher', email: 'dispatcher@example.com', name: 'Dispatcher', role: 'emergency_dispatcher', is_staff: true },
      })))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await rescueApi.getSession();
    await rescueApi.login('dispatcher@example.com', 'secret');
    await rescueApi.logout();

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/auth/session/', expect.objectContaining({ credentials: 'include' }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/auth/session/login/', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'Content-Type': 'application/json', 'X-CSRFToken': 'csrf token' }),
      body: JSON.stringify({ username: 'dispatcher@example.com', password: 'secret' }),
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/auth/session/logout/', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'X-CSRFToken': 'csrf token' }),
    }));
  });

  it('retains a single-string field error returned by the account API', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ email: 'An account with this email already exists.' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )));
    await expect(rescueApi.createAccount({ email: 'duplicate@example.test', password: 'testpassword', display_name: 'QA', role: 'user' }))
      .rejects.toMatchObject({ status: 400, fieldErrors: { email: ['An account with this email already exists.'] } });
  });
});
