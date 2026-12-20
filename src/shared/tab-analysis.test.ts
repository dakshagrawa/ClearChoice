import { afterEach, expect, it, vi } from 'vitest';
import { isCurrentActiveTab, isEnableTargetTabActive, queryActiveBrowserTab } from './tab-analysis';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('checks only the current active tab identity, not another window or a stale tab ID', async () => {
  const query = vi.fn().mockResolvedValueOnce([{ id: 42 }]).mockResolvedValueOnce([{ id: 7 }]);
  vi.stubGlobal('chrome', { tabs: { query } });
  await expect(isCurrentActiveTab(42)).resolves.toBe(true);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenCalledWith({ active: true, currentWindow: true });
});

it('falls back to lastFocusedWindow when service worker currentWindow query is empty', async () => {
  const query = vi.fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 7 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  vi.stubGlobal('chrome', { tabs: { query } });
  await expect(isCurrentActiveTab(42)).resolves.toBe(true);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
});

it('falls back to an unambiguous single normal window when both window-focus queries return empty', async () => {
  const query = vi.fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42, windowId: 5 }]);
  vi.stubGlobal('chrome', { tabs: { query } });
  await expect(queryActiveBrowserTab()).resolves.toEqual({ id: 42, windowId: 5 });
  expect(query).toHaveBeenLastCalledWith({ active: true, windowType: 'normal' });

  query
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 7, windowId: 5 }]);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
});

it('fails closed when multiple normal windows exist and window-focus queries are empty', async () => {
  const query = vi.fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42, windowId: 5 }, { id: 99, windowId: 8 }]);
  vi.stubGlobal('chrome', { tabs: { query } });
  await expect(queryActiveBrowserTab()).resolves.toBeUndefined();

  query
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42, windowId: 5 }, { id: 99, windowId: 8 }]);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
});

it('allows transient empty window queries during enable only for the exact active tab and window', async () => {
  const query = vi.fn().mockResolvedValue([]);
  const get = vi.fn()
    .mockResolvedValueOnce({ id: 42, active: true, windowId: 5 })
    .mockResolvedValueOnce({ id: 42, active: false, windowId: 5 })
    .mockResolvedValueOnce({ id: 42, active: true, windowId: 9 })
    .mockRejectedValueOnce(new Error('tab closed'));
  vi.stubGlobal('chrome', { tabs: { query, get } });
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(true);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
});

it('fails closed in isEnableTargetTabActive on window mismatch or ambiguous multi-window queries', async () => {
  const get = vi.fn();
  const query = vi.fn()
    .mockResolvedValueOnce([{ id: 7, windowId: 5 }])
    .mockResolvedValueOnce([{ id: 42, windowId: 9 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42, windowId: 9 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 42, windowId: 5 }, { id: 99, windowId: 8 }]);
  vi.stubGlobal('chrome', { tabs: { query, get } });
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  expect(get).not.toHaveBeenCalled();
});
