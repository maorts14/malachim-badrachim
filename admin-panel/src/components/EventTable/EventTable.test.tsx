import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { rescueApi, type ApiAlert, type ApiUser, type DispatchCandidatePage } from '../../services/api';
import EventTable from './EventTable';

const candidatePage = (users: ApiUser[]): DispatchCandidatePage => ({
  count: users.length,
  page: 1,
  page_size: 25,
  results: users.map((user) => ({
    ...user,
    distance_km: user.latitude === null ? Infinity : Math.abs(user.latitude - 32) * 111,
  })).sort((left, right) => left.distance_km - right.distance_km),
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });

it('shows dispatch failure inside the open dialog and clears it when retrying', async () => {
  const alert: ApiAlert = { id: 5, title: 'Failed dispatch', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const user: ApiUser = { id: 9, user_id: 1, username: 'Responder', display_name: 'Responder', email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: null, is_available: true };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([user]));
  const dispatch = vi.spyOn(rescueApi, 'dispatchAlert').mockRejectedValueOnce(new Error('Dispatch unavailable')).mockResolvedValueOnce(alert);
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click((await within(dialog).findByText('Responder')).closest('label')!.querySelector('input')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('לא ניתן לאשר');
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[0][2]).toBe(dispatch.mock.calls[1][2]);
  expect(await screen.findByText(/לא התקבל אישור שההתראה הוצגה/)).toBeTruthy();
});

it('explains a replay and changes request key when the responder selection changes', async () => {
  const alert: ApiAlert = { id: 10, title: 'Uncertain dispatch', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const user = (id: number): ApiUser => ({ id, user_id: id, username: `Responder ${id}`, display_name: `Responder ${id}`, email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: null, is_available: true });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([user(1), user(2)]));
  const dispatch = vi.spyOn(rescueApi, 'dispatchAlert').mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({ ...alert, idempotent_replay: true });
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click((await within(dialog).findByText('Responder 1')).closest('label')!.querySelector('input')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  await within(dialog).findByRole('alert');
  fireEvent.click((await within(dialog).findByText('Responder 2')).closest('label')!.querySelector('input')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  await screen.findByText(/הבקשה הקודמת לשיבוץ כבר טופלה/);
  expect(dispatch.mock.calls[0][2]).not.toBe(dispatch.mock.calls[1][2]);
});

it('allows recovery when incident refresh fails while the dispatch dialog is open', async () => {
  const alert: ApiAlert = { id: 6, title: 'Refresh while dispatching', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const user: ApiUser = { id: 9, user_id: 1, username: 'Responder', display_name: 'Responder', email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: null, is_available: true };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValueOnce([alert]).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([user]));
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click((await within(dialog).findByText('Responder')).closest('label')!.querySelector('input')!);
  fireEvent(document, new Event('visibilitychange'));
  const error = await within(dialog).findByRole('alert');
  expect(error.textContent).toContain('טעינת האירועים נכשלה');
  expect((within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'רענון אירועים' }));
  await waitFor(() => expect((within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }) as HTMLButtonElement).disabled).toBe(false));
  expect(within(dialog).queryByRole('alert')).toBeNull();
});

it('explains when incident filters produce no results', async () => {
  const alert: ApiAlert = { id: 3, title: 'Available incident', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
  render(<EventTable />);
  await screen.findByText('Available incident');
  fireEvent.change(screen.getByLabelText('חיפוש אירוע'), { target: { value: 'does not match' } });
  expect(screen.getByText('לא נמצאו אירועים התואמים לסינון.')).toBeTruthy();
  expect(screen.queryByText('Available incident')).toBeNull();
  fireEvent.change(screen.getByLabelText('חיפוש אירוע'), { target: { value: '' } });
  expect(screen.queryByText('לא נמצאו אירועים התואמים לסינון.')).toBeNull();
  expect(screen.getByText('Available incident')).toBeTruthy();
});

it('warns for old locations while leaving recent locations unmarked', async () => {
  const alert: ApiAlert = { id: 4, title: 'Freshness', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const user = (id: number, name: string, ageMinutes: number): ApiUser => ({
    id, user_id: id, username: name, display_name: name, email: '', phone: '', role: 'user',
    latitude: 32, longitude: 34, location_updated_at: new Date(Date.now() - ageMinutes * 60000).toISOString(), is_available: true,
  });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([user(1, 'Recent', 1), user(2, 'Old', 6)]));
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  const recent = (await within(dialog).findByText('Recent')).closest('label')!;
  const old = within(dialog).getByText('Old').closest('label')!;
  expect(recent.textContent).not.toContain('מיקום ישן או לא ידוע');
  expect(old.textContent).toContain('מיקום ישן או לא ידוע');
});

it('orders responders by distance, shows status, and dispatches account IDs', async () => {
  const alert: ApiAlert = { id: 7, title: 'Incident', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const user = (id: number, name: string, lat: number | null, available: boolean | null): ApiUser => ({
    id: id + 100, user_id: id, username: name, display_name: name, email: `${name}@example.test`,
    phone: '', role: 'user', latitude: lat, longitude: lat === null ? null : 34,
    location_updated_at: lat === null ? null : '2026-01-01T00:00:00Z', is_available: available,
  });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
  const responders = [user(3, 'Unknown', null, null), user(2, 'Far', 33, false), user(1, 'Near', 32.001, true)];
  vi.spyOn(rescueApi, 'listDispatchCandidates').mockImplementation(async (_alertId, filters) =>
    candidatePage(filters.availableOnly && filters.radiusKm === '5' ? [responders[2]] : responders));
  const dispatch = vi.spyOn(rescueApi, 'dispatchAlert').mockResolvedValue(alert);
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  const near = await within(dialog).findByText('Near');
  const labels = Array.from(dialog.querySelectorAll('.responder-option'));
  expect(labels.map((label) => label.querySelector('strong')?.textContent)).toEqual(['Near', 'Far', 'Unknown']);
  expect(labels[0].textContent).toContain('זמין/ה');
  expect(labels[1].textContent).toContain('לא זמין/ה');
  expect(labels[2].textContent).toContain('מיקום לא ידוע');
  expect(labels[2].textContent).toContain('זמינות לא ידועה');
  expect(labels[2].textContent).toContain('מיקום ישן או לא ידוע');
  fireEvent.change(within(dialog).getByLabelText('מרחק מרבי בקו אווירי'), { target: { value: '5' } });
  fireEvent.click(within(dialog).getByLabelText('רק מי שסימנו שהם זמינים'));
  await waitFor(() => {
    expect(within(dialog).queryByText('Far')).toBeNull();
    expect(within(dialog).queryByText('Unknown')).toBeNull();
    expect(within(dialog).getByText('Near')).toBeTruthy();
  });
  fireEvent.click(near.closest('label')!.querySelector('input')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  expect(dispatch).toHaveBeenCalledWith(7, [1], expect.any(String));
  expect(await screen.findByText(/לא התקבל אישור שההתראה הוצגה/)).toBeTruthy();
});

it('keeps active assignments read-only and explicitly re-dispatches declined responders', async () => {
  const alert: ApiAlert = { id: 8, title: 'Existing', description: '', latitude: 32, longitude: 34,
    status: 'ACCEPTED', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    assignments: [
      { user_id: 1, username: 'Active', status: 'ACCEPTED', dispatched_at: '2026-01-01T00:00:00Z', responded_at: null },
      { user_id: 2, username: 'Declined', status: 'DECLINED', dispatched_at: '2026-01-01T00:00:00Z', responded_at: null },
    ] };
  const user = (id: number, name: string): ApiUser => ({ id: id + 100, user_id: id, username: name, display_name: name, email: '', phone: '', role: 'user', latitude: null, longitude: null, location_updated_at: null, is_available: null });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([user(1, 'Active'), user(2, 'Declined')]));
  const dispatch = vi.spyOn(rescueApi, 'dispatchAlert').mockResolvedValue(alert);
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  const active = (await within(dialog).findByText('Active')).closest('label')!.querySelector('input')!;
  const declined = within(dialog).getByText('Declined').closest('label')!.querySelector('input')!;
  expect(active.checked).toBe(true);
  expect(active.disabled).toBe(true);
  expect(declined.checked).toBe(false);
  fireEvent.click(declined);
  fireEvent.click(within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }));
  expect(dispatch).toHaveBeenCalledWith(8, [2], expect.any(String));
});

it('refreshes responder availability and blocks dispatch after a failed refresh', async () => {
  const alert: ApiAlert = { id: 9, title: 'Refresh', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const responder: ApiUser = { id: 101, user_id: 1, username: 'Volunteer', display_name: 'Volunteer', email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: '2026-01-01T00:00:00Z', is_available: true };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValueOnce(candidatePage([responder])).mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce(candidatePage([{ ...responder, is_available: false }]));
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click((await within(dialog).findByText('Volunteer')).closest('label')!.querySelector('input')!);
  fireEvent.click(within(dialog).getByRole('button', { name: 'רענון מתנדבים' }));
  expect(await within(dialog).findByRole('alert')).toBeTruthy();
  expect((within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'רענון מתנדבים' }));
  expect(await within(dialog).findByText(/לא זמין\/ה/)).toBeTruthy();
  expect((within(dialog).getByRole('button', { name: 'שיבוץ נבחרים' }) as HTMLButtonElement).disabled).toBe(false);
});

it('refreshes an open picker and warns when a selected responder becomes unavailable', async () => {
  const alert: ApiAlert = { id: 22, title: 'Live availability', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const responder: ApiUser = { id: 101, user_id: 1, username: 'Volunteer', display_name: 'Volunteer', email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: '2026-01-01T00:00:00Z', is_available: true };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValueOnce(candidatePage([responder])).mockResolvedValue(candidatePage([{ ...responder, is_available: false, latitude: 32.01 }]));
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  const checkbox = (await within(dialog).findByText('Volunteer')).closest('label')!.querySelector('input')!;
  fireEvent.click(checkbox);
  fireEvent(document, new Event('visibilitychange'));
  expect(await within(dialog).findByText(/לא זמין\/ה/)).toBeTruthy();
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  expect(within(dialog).getByText(/זמינות אינה מסומנת כפעילה עבור 1/)).toBeTruthy();
  expect(within(dialog).getByText(/1\.1 ק״מ/)).toBeTruthy();
});

it('ignores a response from a previously closed assignment dialog', async () => {
  const alert: ApiAlert = { id: 10, title: 'Reopened', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const responder = (name: string): ApiUser => ({ id: 101, user_id: 1, username: name, display_name: name, email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: null, is_available: true });
let finishOldRequest!: (page: DispatchCandidatePage) => void;
const oldRequest = new Promise<DispatchCandidatePage>((resolve) => { finishOldRequest = resolve; });
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockReturnValueOnce(oldRequest).mockResolvedValueOnce(candidatePage([responder('Current')]));
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  fireEvent.click(screen.getByRole('button', { name: 'סגירה' }));
  fireEvent.click(screen.getByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Current')).toBeTruthy();
await act(async () => { finishOldRequest(candidatePage([responder('Old')])); await oldRequest; });
  expect(within(dialog).getByText('Current')).toBeTruthy();
  expect(within(dialog).queryByText('Old')).toBeNull();
});

it('requests a reminder for pending assignees without claiming delivery', async () => {
  const alert: ApiAlert = { id: 11, title: 'Reminder', description: '', latitude: 32, longitude: 34,
    status: 'DISPATCHED', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    assignments: [{ user_id: 1, username: 'Pending', status: 'PENDING', dispatched_at: '2026-01-01T00:00:00Z', responded_at: null }] };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValue([alert]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([]));
  const remind = vi.spyOn(rescueApi, 'remindPending').mockResolvedValue({ pending_count: 1 });
  render(<EventTable />);
  fireEvent.click(await screen.findByRole('button', { name: 'שבץ' }));
  fireEvent.click(await screen.findByRole('button', { name: 'שליחת תזכורת לכל הממתינים' }));
  expect(remind).toHaveBeenCalledWith(11);
  expect(await screen.findByText(/הצגה במכשיר אינה מאושרת/)).toBeTruthy();
});

it('updates responder status in the table and open assignment dialog', async () => {
  const alert: ApiAlert = { id: 12, title: 'Live incident', description: '', latitude: 32, longitude: 34,
    status: 'DISPATCHED', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    assignments: [{ user_id: 1, username: 'Responder', status: 'PENDING', dispatched_at: '2026-01-01T00:00:00Z', responded_at: null }] };
  const responder: ApiUser = { id: 101, user_id: 1, username: 'Responder', display_name: 'Responder', email: '', phone: '', role: 'user', latitude: 32, longitude: 34, location_updated_at: null, is_available: true };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValueOnce([alert]).mockResolvedValue([{ ...alert, status: 'ACCEPTED', assignments: [{ ...alert.assignments[0], status: 'ACCEPTED' }] }]);
vi.spyOn(rescueApi, 'listDispatchCandidates').mockResolvedValue(candidatePage([responder]));
  render(<EventTable />);
  const row = (await screen.findByText('Live incident')).closest('tr')!;
  expect(within(row).getByText(/ממתין למענה/)).toBeTruthy();
  fireEvent.click(within(row).getByRole('button', { name: 'שבץ' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('ממתין למענה')).toBeTruthy();
  fireEvent(document, new Event('visibilitychange'));
  expect(await within(dialog).findByText('אישר הגעה')).toBeTruthy();
  expect(within(row).getByText(/אישר הגעה/)).toBeTruthy();
});

it('warns and blocks actions when incident refresh fails', async () => {
  const alert: ApiAlert = { id: 13, title: 'Stale incident', description: '', latitude: 32, longitude: 34,
    status: 'OPEN', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValueOnce([alert]).mockRejectedValueOnce(new Error('Offline'));
  render(<EventTable />);
  await screen.findByText('Stale incident');
  fireEvent(document, new Event('visibilitychange'));
  expect(await screen.findByText('ייתכן שרשימת האירועים אינה מעודכנת.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'שבץ' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'סגור' }) as HTMLButtonElement).disabled).toBe(true);
});

it('requires confirmation to cancel and displays the cancelled state', async () => {
  const alert: ApiAlert = { id: 14, title: 'Cancel incident', description: '', latitude: 32, longitude: 34,
    status: 'DISPATCHED', priority: 'HIGH', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', assignments: [] };
  const cancelled: ApiAlert = { ...alert, status: 'CANCELLED' };
  vi.spyOn(rescueApi, 'listAlerts').mockResolvedValueOnce([alert]).mockResolvedValue([cancelled]);
  const update = vi.spyOn(rescueApi, 'updateAlert').mockResolvedValue(cancelled);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<EventTable />);
  const cancel = await screen.findByRole('button', { name: 'בטל אירוע' });
  fireEvent.click(cancel);
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(cancel);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledWith(14, { status: 'CANCELLED' });
  expect(await screen.findByText('בוטל')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'בטל אירוע' }) as HTMLButtonElement).disabled).toBe(true);
});
