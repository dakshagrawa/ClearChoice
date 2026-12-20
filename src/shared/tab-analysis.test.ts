import { afterEach, expect, it, vi } from 'vitest';
import { isCurrentActiveTab, isEnableTargetTabActive } from './tab-analysis';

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
    .mockResolvedValueOnce([]);
  vi.stubGlobal('chrome', { tabs: { query } });
  await expect(isCurrentActiveTab(42)).resolves.toBe(true);
  await expect(isCurrentActiveTab(42)).resolves.toBe(false);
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

it('fails closed in isEnableTargetTabActive when currentWindow or lastFocusedWindow reports a different tab', async () => {
  const get = vi.fn();
  const query = vi.fn()
    .mockResolvedValueOnce([{ id: 7 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 7 }]);
  vi.stubGlobal('chrome', { tabs: { query, get } });
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  await expect(isEnableTargetTabActive(42, 5)).resolves.toBe(false);
  expect(get).not.toHaveBeenCalled();
});
