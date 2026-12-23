import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, rescueApi, type ApiUser } from '../../services/api';
import Situation from './Situation';
import { toDashboardUser } from '../../data/userPresentation';

const auth = vi.hoisted(() => ({ role: 'manager' }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, role: auth.role } }) }));

const person: ApiUser = { id: 9, user_id: 12, username: 'volunteer', display_name: 'Dana', email: 'dana@example.test', phone: '', role: 'user', latitude: null, longitude: null, location_updated_at: null, is_available: null, is_active: true };
beforeEach(() => { auth.role = 'manager'; vi.spyOn(rescueApi, 'listUsers').mockResolvedValue([person]); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('lets a manager change a role and reports the saved role', async () => {
  const save = vi.spyOn(rescueApi, 'updateUserRole').mockResolvedValue({ ...person, role: 'emergency_dispatcher' });
  render(<Situation />);
  fireEvent.change(await screen.findByLabelText('תפקיד של Dana'), { target: { value: 'emergency_dispatcher' } });
  fireEvent.click(screen.getByRole('button', { name: 'שמירת תפקיד' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(9, 'emergency_dispatcher'));
  await waitFor(() => expect((screen.getByLabelText('תפקיד של Dana') as HTMLSelectElement).value).toBe('emergency_dispatcher'));
  expect((screen.getByRole('button', { name: 'שמירת תפקיד' }) as HTMLButtonElement).disabled).toBe(true);
});

it('requires confirmation before disabling an account', async () => {
  const disable = vi.spyOn(rescueApi, 'setUserActive').mockResolvedValue({ ...person, is_active: false });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<Situation />);
  fireEvent.click(await screen.findByRole('button', { name: 'השבתת חשבון' }));
  await waitFor(() => expect(disable).toHaveBeenCalledWith(9, false));
  expect(await screen.findByText('חשבון מושבת')).toBeTruthy();
});

it('shows a disabled available person as disabled and lets a manager reactivate them', async () => {
  const disabled = { ...person, is_active: false, is_available: true, location_updated_at: new Date().toISOString() };
  vi.mocked(rescueApi.listUsers).mockResolvedValue([disabled]);
  const activate = vi.spyOn(rescueApi, 'setUserActive').mockResolvedValue({ ...disabled, is_active: true });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  expect(toDashboardUser(disabled).status).toBe('מושבת');
  expect(toDashboardUser(disabled).dotColor).toBe('grey');
  render(<Situation />);
  expect(await screen.findByText('מושבת')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'הפעלת חשבון' }));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(9, true));
  expect(await within(screen.getByText('Dana').closest('tr')!).findByText('זמין')).toBeTruthy();
});

it('creates an account and clears the initial password', async () => {
  const create = vi.spyOn(rescueApi, 'createAccount').mockResolvedValue({ ...person, id: 15, user_id: 16, display_name: 'New person', email: 'new@example.test' });
  render(<Situation />);
  fireEvent.click(await screen.findByText('יצירת חשבון'));
  fireEvent.change(screen.getByLabelText('שם'), { target: { value: 'New person' } });
  fireEvent.change(screen.getByLabelText('דוא״ל'), { target: { value: 'new@example.test' } });
  fireEvent.change(screen.getByLabelText('סיסמה ראשונית'), { target: { value: 'testpassword' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור חשבון' }));
  await waitFor(() => expect(create).toHaveBeenCalledWith({ email: 'new@example.test', password: 'testpassword', display_name: 'New person', role: 'user' }));
  expect((screen.getByLabelText('סיסמה ראשונית') as HTMLInputElement).value).toBe('');
  expect(await screen.findByText('New person')).toBeTruthy();
});

it('reloads the complete directory if an account is created before the initial list arrives', async () => {
  const created = { ...person, id: 15, user_id: 16, display_name: 'New person', email: 'new@example.test' };
  let finishInitial!: (users: ApiUser[]) => void;
  vi.mocked(rescueApi.listUsers)
    .mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve; }))
    .mockResolvedValueOnce([person, created]);
  vi.spyOn(rescueApi, 'createAccount').mockResolvedValue(created);
  render(<Situation />);
  fireEvent.click(await screen.findByText('יצירת חשבון'));
  fireEvent.change(screen.getByLabelText('שם'), { target: { value: 'New person' } });
  fireEvent.change(screen.getByLabelText('דוא״ל'), { target: { value: 'new@example.test' } });
  fireEvent.change(screen.getByLabelText('סיסמה ראשונית'), { target: { value: 'testpassword' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור חשבון' }));
  expect(await screen.findByText('New person')).toBeTruthy();
  expect(await screen.findByText('Dana')).toBeTruthy();
  finishInitial([person]);
  await waitFor(() => expect(screen.getByText('New person')).toBeTruthy());
});

it('does not duplicate a newly created account already received by a refresh', async () => {
  const created = { ...person, id: 15, user_id: 16, display_name: 'New person', email: 'new@example.test' };
  let finishCreate!: (account: ApiUser) => void;
  vi.spyOn(rescueApi, 'createAccount').mockImplementation(() => new Promise(resolve => { finishCreate = resolve; }));
  vi.mocked(rescueApi.listUsers).mockResolvedValueOnce([person]).mockResolvedValueOnce([person, created]);
  render(<Situation />);
  await screen.findByText('Dana');
  fireEvent.click(screen.getByText('יצירת חשבון'));
  fireEvent.change(screen.getByLabelText('שם'), { target: { value: 'New person' } });
  fireEvent.change(screen.getByLabelText('דוא״ל'), { target: { value: 'new@example.test' } });
  fireEvent.change(screen.getByLabelText('סיסמה ראשונית'), { target: { value: 'testpassword' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור חשבון' }));
  fireEvent.click(screen.getByRole('button', { name: 'רענן' }));
  await screen.findByText('New person');
  finishCreate(created);
  await waitFor(() => expect((screen.getByLabelText('סיסמה ראשונית') as HTMLInputElement).value).toBe(''));
  await waitFor(() => expect(screen.getAllByText('New person')).toHaveLength(1));
});

it('shows and clears account field errors beside the relevant input', async () => {
  vi.spyOn(rescueApi, 'createAccount').mockRejectedValue(new ApiError('יש לתקן את השדות המסומנים.', 400, { email: ['An account with this email already exists.'] }));
  render(<Situation />);
  fireEvent.click(await screen.findByText('יצירת חשבון'));
  fireEvent.change(screen.getByLabelText('שם'), { target: { value: 'New person' } });
  const email = screen.getByLabelText('דוא״ל');
  fireEvent.change(email, { target: { value: 'duplicate@example.test' } });
  fireEvent.change(screen.getByLabelText('סיסמה ראשונית'), { target: { value: 'testpassword' } });
  fireEvent.click(screen.getByRole('button', { name: 'צור חשבון' }));
  expect(await screen.findByText('An account with this email already exists.')).toBeTruthy();
  expect(email.getAttribute('aria-invalid')).toBe('true');
  expect(email.getAttribute('aria-describedby')).toBe('account-email-error');
  fireEvent.change(email, { target: { value: 'different@example.test' } });
  expect(screen.queryByText('An account with this email already exists.')).toBeNull();
  expect(email.getAttribute('aria-invalid')).toBe('false');
});

it('does not show account administration to dispatchers', async () => {
  auth.role = 'emergency_dispatcher';
  render(<Situation />);
  await screen.findByText('Dana');
  expect(screen.queryByText('יצירת חשבון')).toBeNull();
  expect(screen.queryByRole('button', { name: 'השבתת חשבון' })).toBeNull();
});
