import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AlertModal from './AlertModal';
import { rescueApi } from '../../services/api';

const incident = (id: number, title: string) => ({
  id, title, description: 'Test', latitude: 32, longitude: 34,
  status: 'OPEN' as const, priority: 'HIGH' as const,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  assignments: [], my_assignment_status: null,
});

beforeEach(() => { vi.spyOn(rescueApi, 'listAlerts'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('reopening shows the latest list instead of the previously selected incident', async () => {
  vi.mocked(rescueApi.listAlerts).mockResolvedValueOnce([incident(1, 'Old incident')]).mockResolvedValueOnce([incident(2, 'New incident')]);
  const view = render(<AlertModal open onClose={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: /Old incident/ }));
  expect(screen.getByText('סטטוס:')).toBeTruthy();
  view.rerender(<AlertModal open={false} onClose={() => {}} />);
  view.rerender(<AlertModal open onClose={() => {}} />);
  expect(await screen.findByRole('button', { name: /New incident/ })).toBeTruthy();
  expect(screen.queryByText('Old incident')).toBeNull();
});

it('offers retry after a failure and ignores responses from a previous opening', async () => {
  let resolveOld!: (value: ReturnType<typeof incident>[]) => void;
  vi.mocked(rescueApi.listAlerts)
    .mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([incident(2, 'Recovered incident')]);
  const view = render(<AlertModal open onClose={() => {}} />);
  view.rerender(<AlertModal open={false} onClose={() => {}} />);
  view.rerender(<AlertModal open onClose={() => {}} />);
  expect(await screen.findByText(/offline/)).toBeTruthy();
  await act(async () => resolveOld([incident(1, 'Stale incident')]));
  expect(screen.queryByText('Stale incident')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'נסה שוב' }));
  expect(await screen.findByRole('button', { name: /Recovered incident/ })).toBeTruthy();
});
