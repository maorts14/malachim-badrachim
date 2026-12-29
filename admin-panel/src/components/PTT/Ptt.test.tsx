import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => ({
  role: 'emergency_dispatcher',
  connectFactory: null as null | (() => Promise<void>),
  rooms: [] as Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    startAudio: ReturnType<typeof vi.fn>;
    localParticipant: { setMicrophoneEnabled: ReturnType<typeof vi.fn> };
  }>,
  api: {
    listGroups: vi.fn(),
    listUsers: vi.fn(),
    getPttRoomCredentials: vi.fn(),
    createGroup: vi.fn(),
    updateGroup: vi.fn(),
    deleteGroup: vi.fn(),
  },
}));

vi.mock('livekit-client', () => ({
  Room: class {
    connect = vi.fn(() => testState.connectFactory?.() ?? Promise.resolve());
    disconnect = vi.fn().mockResolvedValue(undefined);
    startAudio = vi.fn().mockResolvedValue(undefined);
    localParticipant = { setMicrophoneEnabled: vi.fn().mockResolvedValue(undefined) };
    on = vi.fn();

    constructor() {
      testState.rooms.push(this);
    }
  },
  RoomEvent: {
    TrackSubscribed: 'TrackSubscribed',
    TrackUnsubscribed: 'TrackUnsubscribed',
    ActiveSpeakersChanged: 'ActiveSpeakersChanged',
    Disconnected: 'Disconnected',
    Reconnecting: 'Reconnecting',
    Reconnected: 'Reconnected',
  },
  Track: { Kind: { Audio: 'audio' } },
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { role: testState.role } }),
}));

vi.mock('@/services/api', () => ({
  rescueApi: testState.api,
  isApiError: (error: unknown) => error instanceof Error && 'status' in error,
}));

import Ptt from './Ptt';

describe('Ptt', () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    testState.rooms.length = 0;
    testState.connectFactory = null;
    testState.role = 'emergency_dispatcher';
  });

  it('mutes if the button is released before microphone activation finishes', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' });
    render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    const button = await screen.findByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
    const room = testState.rooms[0]!;
    let activate!: () => void;
    const pending = new Promise<void>((resolve) => { activate = resolve; });
    room.localParticipant.setMicrophoneEnabled.mockImplementation((enabled: boolean) => enabled ? pending : Promise.resolve());
    fireEvent.pointerDown(button);
    await waitFor(() => expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true));
    fireEvent.pointerUp(button);
    await act(async () => { activate(); await pending; });
    await waitFor(() => expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false));
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('mutes and blocks transmission while reconnecting, then allows a fresh press', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' });
    render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    const button = await screen.findByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
    const room = testState.rooms[0]!;
    fireEvent.pointerDown(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    const handlers = (room as typeof room & { on: ReturnType<typeof vi.fn> }).on.mock.calls;
    const reconnecting = handlers.find(([event]) => event === 'Reconnecting')![1];
    const reconnected = handlers.find(([event]) => event === 'Reconnected')![1];
    await act(async () => { reconnecting(); });
    expect(screen.getByText(/מתחבר\/ת מחדש/)).toBeTruthy();
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    await act(async () => { reconnected(); });
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.pointerDown(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
  });

  it('does not connect a room after the screen is removed during token loading', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    let finish!: (value: { url: string; room: string; token: string }) => void;
    const pending = new Promise<{ url: string; room: string; token: string }>((resolve) => { finish = resolve; });
    testState.api.getPttRoomCredentials.mockReturnValue(pending);
    const rendered = render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    rendered.unmount();
    await act(async () => { finish({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' }); await pending; });
    expect(testState.rooms).toHaveLength(0);
  });

  it('disconnects a room that finishes connecting after the screen is removed', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' });
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    testState.connectFactory = () => pending;
    const rendered = render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    await waitFor(() => expect(testState.rooms).toHaveLength(1));
    const room = testState.rooms[0]!;
    rendered.unmount();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(room.disconnect).toHaveBeenCalled());
    expect(room.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
  });

  it('disconnects if muting fails after release', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' });
    render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    const button = await screen.findByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
    const room = testState.rooms[0]!;
    room.localParticipant.setMicrophoneEnabled.mockImplementation((enabled: boolean) => enabled ? Promise.resolve() : Promise.reject(new Error('mute failed')));
    fireEvent.pointerDown(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    fireEvent.pointerUp(button);
    await waitFor(() => expect(room.disconnect).toHaveBeenCalled());
    expect((await screen.findByRole('alert')).textContent).toContain('mute failed');
  });

  it('mutes when the browser window loses focus during transmission', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({ url: 'ws://livekit.test:7880', room: 'group-7', token: 'group-token' });
    render(<Ptt />);
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));
    const button = await screen.findByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
    const room = testState.rooms[0]!;
    fireEvent.pointerDown(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    fireEvent.blur(window);
    await waitFor(() => expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false));
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('allows a dispatcher to delete a group only after confirmation', async () => {
    testState.api.listGroups.mockResolvedValueOnce([{ id: 7, name: 'North team', members: [] }]).mockResolvedValue([]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.deleteGroup.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<Ptt />);
    const button = await screen.findByRole('button', { name: 'מחק קבוצה' });
    fireEvent.click(button);
    expect(testState.api.deleteGroup).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(testState.api.deleteGroup).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByRole('button', { name: /North team/ })).toBeNull());
    confirm.mockRestore();
  });

  it('prevents editing or selecting another group while creation is pending', async () => {
    testState.role = 'manager';
    const existing = { id: 7, name: 'North team', members: [] };
    const created = { id: 8, name: 'New team', members: [] };
    testState.api.listGroups.mockResolvedValueOnce([existing]).mockResolvedValue([existing, created]);
    testState.api.listUsers.mockResolvedValue([]);
    let finish!: (value: typeof created) => void;
    const pending = new Promise<typeof created>((resolve) => { finish = resolve; });
    testState.api.createGroup.mockReturnValue(pending);
    render(<Ptt />);
    const input = await screen.findByPlaceholderText('שם קבוצה חדשה');
    fireEvent.change(input, { target: { value: 'New team' } });
    fireEvent.click(screen.getByRole('button', { name: 'צור קבוצה' }));
    expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /North team/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finish(created); await pending; });
    await waitFor(() => expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).value).toBe('New team'));
    expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).disabled).toBe(false);
  });

  it('warns that a removed member may reconnect temporarily', async () => {
    testState.role = 'manager';
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [12] }]);
    testState.api.listUsers.mockResolvedValue([{ user_id: 12, display_name: 'Volunteer', username: 'volunteer' }]);
    render(<Ptt />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Volunteer' });
    await waitFor(() => expect((checkbox as HTMLInputElement).checked).toBe(true));
    fireEvent.click(checkbox);
    expect(screen.getByText(/חברים שהוסרו עשויים להתחבר מחדש/)).toBeTruthy();
  });

  it('keeps an explicit voice access warning after saving a removal', async () => {
    testState.role = 'manager';
    const before = { id: 7, name: 'North team', members: [12] };
    const after = { ...before, members: [] };
    testState.api.listGroups.mockResolvedValueOnce([before]).mockResolvedValue([after]);
    testState.api.listUsers.mockResolvedValue([{ user_id: 12, display_name: 'Volunteer', username: 'volunteer' }]);
    testState.api.updateGroup.mockResolvedValue(after);
    render(<Ptt />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Volunteer' });
    await waitFor(() => expect((checkbox as HTMLInputElement).checked).toBe(true));
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'שמור חברים ושם' }));
    await waitFor(() => expect(testState.api.updateGroup).toHaveBeenCalledWith(7, { name: 'North team', members: [], expected: { name: 'North team', members: [12] } }));
    expect((await screen.findByRole('alert')).textContent).toContain('לא ניתן לוודא את ניתוקם');
    await waitFor(() => expect(testState.api.listGroups).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert').textContent).toContain('להישאר מחוברים או להתחבר שוב');
  });

  it('does not save an old editor into a different group when the selected group disappears', async () => {
    testState.role = 'manager';
    const oldGroup = { id: 7, name: 'Old team', members: [12] };
    const otherGroup = { id: 8, name: 'Other team', members: [] };
    testState.api.listGroups.mockResolvedValueOnce([oldGroup, otherGroup]).mockResolvedValue([otherGroup]);
    testState.api.listUsers.mockResolvedValue([{ user_id: 12, display_name: 'Volunteer', username: 'volunteer' }]);
    render(<Ptt />);
    await waitFor(() => expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).value).toBe('Old team'));
    fireEvent.click(screen.getByRole('button', { name: 'רענון' }));
    expect(await screen.findByText('הקבוצה שנבחרה אינה זמינה. בחרו קבוצה מהרשימה.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'שמור חברים ושם' })).toBeNull();
    expect(testState.api.updateGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Other team/ }));
    await waitFor(() => expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).value).toBe('Other team'));
  });

  it('blocks stale group edits after refresh until the manager loads the changed data', async () => {
    testState.role = 'manager';
    const before = { id: 7, name: 'North team', members: [12] };
    const changed = { id: 7, name: 'North team', members: [12, 13] };
    testState.api.listGroups.mockResolvedValueOnce([before]).mockResolvedValue([changed]);
    testState.api.listUsers.mockResolvedValue([
      { user_id: 12, display_name: 'Volunteer A', username: 'volunteer-a' },
      { user_id: 13, display_name: 'Volunteer B', username: 'volunteer-b' },
    ]);
    render(<Ptt />);
    await screen.findByRole('checkbox', { name: 'Volunteer A' });
    await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Volunteer A' }) as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'רענון' }));
    await screen.findByText(/הקבוצה השתנתה מאז פתיחת העריכה/);
    expect((screen.getByRole('button', { name: 'שמור חברים ושם' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'טען נתונים מעודכנים' }));
    expect((screen.getByRole('checkbox', { name: 'Volunteer B' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('button', { name: 'שמור חברים ושם' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('refreshes and preserves the draft after the server rejects a concurrent edit', async () => {
    testState.role = 'manager';
    const before = { id: 7, name: 'North team', members: [12] };
    const changed = { id: 7, name: 'North team', members: [12, 13] };
    testState.api.listGroups.mockResolvedValueOnce([before]).mockResolvedValue([changed]);
    testState.api.listUsers.mockResolvedValue([
      { user_id: 12, display_name: 'Volunteer A', username: 'volunteer-a' },
      { user_id: 13, display_name: 'Volunteer B', username: 'volunteer-b' },
    ]);
    testState.api.updateGroup.mockRejectedValue(Object.assign(new Error('Conflict'), {status: 409}));
    render(<Ptt />);
    await waitFor(() => expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).value).toBe('North team'));
    fireEvent.change(screen.getByLabelText('שם הקבוצה'), {target: {value: 'Draft name'}});
    fireEvent.click(screen.getByRole('button', {name: 'שמור חברים ושם'}));
    await screen.findByText(/הקבוצה השתנתה מאז פתיחת העריכה/);
    expect((screen.getByLabelText('שם הקבוצה') as HTMLInputElement).value).toBe('Draft name');
    expect((screen.getByRole('button', {name: 'שמור חברים ושם'}) as HTMLButtonElement).disabled).toBe(true);
    expect(testState.api.updateGroup).toHaveBeenCalledWith(7, {name: 'Draft name', members: [12], expected: {name: 'North team', members: [12]}});
  });

  it('joins the selected live room and enables the microphone only while held', async () => {
    testState.api.listGroups.mockResolvedValue([{ id: 7, name: 'North team', members: [12] }]);
    testState.api.listUsers.mockResolvedValue([]);
    testState.api.getPttRoomCredentials.mockResolvedValue({
      url: 'ws://livekit.test:7880',
      room: 'group-7',
      token: 'group-token',
    });

    render(<Ptt />);

    await screen.findByRole('button', { name: /North team/ });
    fireEvent.click(await screen.findByRole('button', { name: 'התחבר/י לקשר' }));

    await waitFor(() => expect(testState.rooms).toHaveLength(1));
    const room = testState.rooms[0]!;
    expect(testState.api.getPttRoomCredentials).toHaveBeenCalledWith(7);
    expect(room.connect).toHaveBeenCalledWith('ws://livekit.test:7880', 'group-token');
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(false);

    const transmit = screen.getByRole('button', { name: /לחצו והחזיקו כדי לדבר/ });
    fireEvent.pointerDown(transmit);
    await waitFor(() => expect(room.startAudio).toHaveBeenCalledOnce());
    expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(true);

    fireEvent.pointerUp(transmit);
    await waitFor(() => expect(room.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false));
  });
});
