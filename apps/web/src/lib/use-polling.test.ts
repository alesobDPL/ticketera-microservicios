import { act, renderHook } from '@testing-library/react';
import { usePolling } from './use-polling';

let hidden: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
  hidden.mockRestore();
  jest.useRealTimers();
});

async function advance(milliseconds: number) {
  await act(() => jest.advanceTimersByTimeAsync(milliseconds));
}

it('consulta cada 2 s, se pausa al ocultarse y consulta al volver', async () => {
  const poll = jest.fn().mockResolvedValue(undefined);
  const { unmount } = renderHook(() => usePolling(poll, { intervalMs: 2_000, enabled: true }));

  await advance(1_999);
  expect(poll).not.toHaveBeenCalled();
  await advance(2_001);
  expect(poll).toHaveBeenCalledTimes(2);

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await advance(6_000);
  expect(poll).toHaveBeenCalledTimes(2);

  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(poll).toHaveBeenCalledTimes(3);
  unmount();
  await advance(2_000);
  expect(poll).toHaveBeenCalledTimes(3);
});

it('cuenta las fallas consecutivas y restablece la cuenta al recuperarse', async () => {
  const poll = jest.fn().mockRejectedValueOnce(new TypeError()).mockRejectedValueOnce(new TypeError());
  const { result } = renderHook(() => usePolling(poll, { intervalMs: 2_000, enabled: true }));

  await advance(4_000);
  expect(result.current.failures).toBe(2);
  await advance(2_000);
  expect(result.current.failures).toBe(0);
});
