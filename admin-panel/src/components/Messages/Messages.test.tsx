import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rescueApi, type ApiAlert, type ApiMessage } from '../../services/api';
import Messages from './Messages';

vi.mock('../../services/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/api')>(),
  openMessageSocket: vi.fn().mockResolvedValue({ close: vi.fn() }),
}));

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const alert = (id: number, title: string): ApiAlert => ({
  id, title, description: '', latitude: 32, longitude: 34, status: 'OPEN', priority: 'HIGH',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [],
});
const message = (id: number, alertId: number, text: string): ApiMessage => ({
  id, alert: alertId, group: null, title: '', text, latitude: null, longitude: null,
  timestamp: '2026-01-01T00:00:00Z', sender: { id: 1, username: 'Dispatcher', email: '', role: 'manager' },
});

it('does not carry a draft or messages to a different incident', async () => {
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert(1, 'First'), alert(2, 'Second')]);
  vi.spyOn(rescueApi, 'listMessages').mockImplementation(async (id) => [message(id, id, `Message ${id}`)]);
  render(<Messages />);
  expect(await screen.findByText('Message 1')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('תוכן ההודעה'), { target: { value: 'Private draft' } });
  fireEvent.click(screen.getByRole('button', { name: /Second/ }));
  expect(await screen.findByText('Message 2')).toBeTruthy();
  expect(screen.queryByText('Message 1')).toBeNull();
  expect((screen.getByLabelText('תוכן ההודעה') as HTMLInputElement).value).toBe('');
});

it('preserves a new draft typed while an earlier message is sending', async () => {
  let finishSend!: (value: ApiMessage) => void;
  const pending = new Promise<ApiMessage>((resolve) => { finishSend = resolve; });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert(1, 'First')]);
  vi.spyOn(rescueApi, 'listMessages').mockResolvedValue([]);
  vi.spyOn(rescueApi, 'createAlertMessage').mockReturnValue(pending);
  render(<Messages />);
  const input = await screen.findByLabelText('תוכן ההודעה');
  fireEvent.change(input, { target: { value: 'First message' } });
  fireEvent.click(screen.getByRole('button', { name: 'שליחת הודעה' }));
  fireEvent.change(input, { target: { value: 'Next draft' } });
  await act(async () => { finishSend(message(1, 1, 'First message')); await pending; });
  expect((input as HTMLInputElement).value).toBe('Next draft');
  expect(screen.getByText('First message')).toBeTruthy();
});

it('keeps a sent message when an older refresh completes afterward', async () => {
  let finishLoad!: (value: ApiMessage[]) => void;
  const pendingLoad = new Promise<ApiMessage[]>((resolve) => { finishLoad = resolve; });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert(1, 'First')]);
  vi.spyOn(rescueApi, 'listMessages').mockResolvedValueOnce([]).mockReturnValueOnce(pendingLoad);
  vi.spyOn(rescueApi, 'createAlertMessage').mockResolvedValue(message(1, 1, 'New message'));
  render(<Messages />);
  await screen.findByText('עדיין אין הודעות לאירוע זה.');
  fireEvent.click(screen.getByRole('button', { name: 'רענון הודעות' }));
  fireEvent.change(screen.getByLabelText('תוכן ההודעה'), { target: { value: 'New message' } });
  fireEvent.click(screen.getByRole('button', { name: 'שליחת הודעה' }));
  expect(await screen.findByText('New message')).toBeTruthy();
  await act(async () => { finishLoad([]); await pendingLoad; });
  expect(screen.getByText('New message')).toBeTruthy();
});

it('loads dispatcher data in React strict mode', async () => {
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert(1, 'First')]);
  vi.spyOn(rescueApi, 'listMessages').mockResolvedValue([message(1, 1, 'Loaded in strict mode')]);
  render(<StrictMode><Messages /></StrictMode>);
  expect(await screen.findByText('Loaded in strict mode')).toBeTruthy();
});

it('reuses a message ID after a failed send and changes it when the draft changes', async () => {
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert(1, 'First')]);
  vi.spyOn(rescueApi, 'listMessages').mockResolvedValue([]);
  const send = vi.spyOn(rescueApi, 'createAlertMessage').mockRejectedValue(new Error('Offline'));
  render(<Messages />);
  const input = await screen.findByLabelText('תוכן ההודעה');
  const button = screen.getByRole('button', { name: 'שליחת הודעה' });
  fireEvent.change(input, { target: { value: 'First draft' } });
  fireEvent.click(button);
  await screen.findByText('Offline');
  fireEvent.click(button);
  await screen.findByText('Offline');
  expect(send.mock.calls[0][2]).toBe(send.mock.calls[1][2]);
  fireEvent.change(input, { target: { value: 'Edited draft' } });
  fireEvent.click(button);
  await screen.findByText('Offline');
  expect(send.mock.calls[2][2]).not.toBe(send.mock.calls[1][2]);
});
