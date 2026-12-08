import { useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";
import { Mic, Radio, RefreshCw, Users } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { rescueApi, isApiError, type ApiGroup, type ApiUser } from "@/services/api";
import ResourceState from "../ResourceState/ResourceState";
import { useDashboardResource } from "../../hooks/useDashboardResource";
import "./Ptt.css";

const errorMessage = (error: unknown) => error instanceof Error ? error.message : "הפעולה נכשלה. נסו שוב.";
const emptyGroups: ApiGroup[] = [];
const emptyUsers: ApiUser[] = [];

export default function Ptt() {
  const { user } = useAuth();
  const room = useRef<Room | null>(null);
  const connectingRoom = useRef<Room | null>(null);
  const mounted = useRef(false);
  const roomGeneration = useRef(0);
  const transmissionGeneration = useRef(0);
  const selectingGeneration = useRef(0);
  const startingTransmission = useRef(false);
  const mutingCount = useRef(0);
  const audioElements = useRef<HTMLAudioElement[]>([]);
  const loadWorkspace = useCallback(async (): Promise<{ groups: ApiGroup[]; users: ApiUser[] }> => {
    const [groups, users] = await Promise.all([rescueApi.listGroups(), rescueApi.listUsers()]);
    return { groups, users };
  }, []);
  const workspaceResource = useDashboardResource(loadWorkspace);
  const groups = workspaceResource.data?.groups ?? emptyGroups;
  const users = workspaceResource.data?.users ?? emptyUsers;
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [members, setMembers] = useState<number[]>([]);
  const [editingBase, setEditingBase] = useState<ApiGroup | null>(null);
  const [groupName, setGroupName] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [transmitting, setTransmitting] = useState(false);
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [voiceRemovalWarningGroupId, setVoiceRemovalWarningGroupId] = useState<number | null>(null);
  const selectedGroup = groups.find((group) => group.id === selectedGroupId) ?? null;
  const groupChanged = !!selectedGroup && !!editingBase && (
    selectedGroup.name !== editingBase.name ||
    selectedGroup.members.length !== editingBase.members.length ||
    selectedGroup.members.some((id) => !editingBase.members.includes(id))
  );
  const canManageGroups = user?.role === "manager";
  const removingMembers = selectedGroup?.members.some((id) => !members.includes(id)) ?? false;

  const disconnect = useCallback(async () => {
    roomGeneration.current++;
    transmissionGeneration.current++;
    const rooms = new Set([room.current, connectingRoom.current].filter((item): item is Room => item !== null));
    room.current = null;
    connectingRoom.current = null;
    audioElements.current.forEach((element) => element.remove());
    audioElements.current = [];
    const results = await Promise.allSettled([...rooms].map((item) => item.disconnect()));
    if (mounted.current) {
      setConnected(false);
      setReconnecting(false);
      setConnecting(false);
      setTransmitting(false);
      setActiveSpeakers([]);
      if (results.some((result) => result.status === 'rejected')) setActionError('ניתוק הקשר נכשל.');
    }
  }, []);

  const selectGroup = useCallback(async (group: ApiGroup) => {
    const generation = ++selectingGeneration.current;
    await disconnect();
    if (!mounted.current || generation !== selectingGeneration.current) return;
    setSelectedGroupId(group.id);
    setEditingBase(group);
    setGroupName(group.name);
    setMembers(group.members);
  }, [disconnect]);

  useEffect(() => {
    if (selectedGroupId === null && groups[0]) {
      const initialGroup = groups[0];
      queueMicrotask(() => {
        if (!mounted.current) return;
        setSelectedGroupId(initialGroup.id);
        setEditingBase(initialGroup);
        setGroupName(initialGroup.name);
        setMembers(initialGroup.members);
      });
    }
  }, [groups, selectedGroupId]);

  useEffect(() => {
    const selection = selectingGeneration;
    mounted.current = true;
    return () => { mounted.current = false; selection.current++; void disconnect(); };
  }, [disconnect]);

  const joinSelectedGroup = async () => {
    if (!selectedGroup || room.current || connecting) return;
    const generation = ++roomGeneration.current;
    setConnecting(true);
    setActionError(null);
    let nextRoom: Room | null = null;
    let adopted = false;
    try {
      const credentials = await rescueApi.getPttRoomCredentials(selectedGroup.id);
      if (!mounted.current || generation !== roomGeneration.current) return;
      nextRoom = new Room();
      connectingRoom.current = nextRoom;
      const joiningRoom = nextRoom;
      nextRoom.on(RoomEvent.TrackSubscribed, (track) => {
        if (room.current !== joiningRoom && connectingRoom.current !== joiningRoom) return;
        if (track.kind !== Track.Kind.Audio) return;
        const element = track.attach() as HTMLAudioElement;
        element.autoplay = true;
        document.body.append(element);
        audioElements.current.push(element);
      });
      nextRoom.on(RoomEvent.TrackUnsubscribed, (track) => {
        if (room.current !== joiningRoom && connectingRoom.current !== joiningRoom) return;
        if (track.kind !== Track.Kind.Audio) return;
        track.detach().forEach((element) => element.remove());
        audioElements.current = audioElements.current.filter((element) => element.isConnected);
      });
      nextRoom.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (room.current !== joiningRoom && connectingRoom.current !== joiningRoom) return;
        setActiveSpeakers(speakers.map((speaker) => speaker.name || speaker.identity));
      });
      nextRoom.on(RoomEvent.Reconnecting, () => {
        if (room.current !== joiningRoom) return;
        transmissionGeneration.current++;
        setReconnecting(true);
        setTransmitting(false);
        setActiveSpeakers([]);
        void muteOrDisconnect(joiningRoom);
      });
      nextRoom.on(RoomEvent.Reconnected, () => {
        if (room.current !== joiningRoom) return;
        setReconnecting(false);
      });
      nextRoom.on(RoomEvent.Disconnected, () => {
        if (room.current !== joiningRoom) return;
        transmissionGeneration.current++;
        room.current = null;
        setConnected(false);
        setReconnecting(false);
        setTransmitting(false);
        setActiveSpeakers([]);
      });
      await nextRoom.connect(credentials.url, credentials.token);
      if (!mounted.current || generation !== roomGeneration.current) return;
      await nextRoom.localParticipant.setMicrophoneEnabled(false);
      if (!mounted.current || generation !== roomGeneration.current) return;
      connectingRoom.current = null;
      room.current = nextRoom;
      adopted = true;
      setConnected(true);
    } catch (joinError) {
      if (mounted.current && generation === roomGeneration.current) setActionError(errorMessage(joinError));
    } finally {
      if (nextRoom && !adopted) {
        if (connectingRoom.current === nextRoom) connectingRoom.current = null;
        try { await nextRoom.disconnect(); } catch { /* The room is already being discarded. */ }
      }
      if (mounted.current && generation === roomGeneration.current) setConnecting(false);
    }
  };

  const muteOrDisconnect = useCallback(async (target: Room) => {
    mutingCount.current++;
    try {
      await target.localParticipant.setMicrophoneEnabled(false);
    } catch (muteError) {
      if (room.current === target) await disconnect();
      if (mounted.current) setActionError(errorMessage(muteError));
    } finally {
      mutingCount.current--;
    }
  }, [disconnect]);

  const startTransmission = async () => {
    if (!room.current) {
      await joinSelectedGroup();
      return;
    }
    if (reconnecting || startingTransmission.current || mutingCount.current > 0) return;
    const target = room.current;
    const generation = ++transmissionGeneration.current;
    startingTransmission.current = true;
    try {
      await target.startAudio();
      if (!mounted.current || generation !== transmissionGeneration.current || room.current !== target) return;
      await target.localParticipant.setMicrophoneEnabled(true);
      if (!mounted.current || generation !== transmissionGeneration.current || room.current !== target) {
        await muteOrDisconnect(target);
        return;
      }
      setTransmitting(true);
    } catch (transmitError) {
      if (room.current === target) await disconnect();
      if (mounted.current) setActionError(errorMessage(transmitError));
    } finally {
      startingTransmission.current = false;
    }
  };

  const stopTransmission = useCallback(() => {
    transmissionGeneration.current++;
    const target = room.current;
    if (target) void muteOrDisconnect(target);
    if (mounted.current) setTransmitting(false);
  }, [muteOrDisconnect]);

  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState !== 'visible') stopTransmission(); };
    window.addEventListener('blur', stopTransmission);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.removeEventListener('blur', stopTransmission); document.removeEventListener('visibilitychange', onVisibility); };
  }, [stopTransmission]);

  const saveGroup = async () => {
    if (!selectedGroup || !editingBase || groupChanged || workspaceResource.error || workspaceResource.refreshing || !groupName.trim()) return;
    setSaving(true);
    setActionError(null);
    try {
      const updated = await rescueApi.updateGroup(selectedGroup.id, { name: groupName.trim(), members, expected: { name: editingBase.name, members: editingBase.members } });
      setEditingBase(updated);
      if (removingMembers) setVoiceRemovalWarningGroupId(selectedGroup.id);
      await workspaceResource.refresh();
    } catch (saveError) {
      setActionError(errorMessage(saveError));
      if (isApiError(saveError) && saveError.status === 409) await workspaceResource.refresh();
    } finally {
      setSaving(false);
    }
  };

  const createGroup = async () => {
    if (!newGroupName.trim()) return;
    setSaving(true);
    setActionError(null);
    try {
      const created = await rescueApi.createGroup({ name: newGroupName.trim(), members: [] });
      setNewGroupName("");
      await workspaceResource.refresh();
      await selectGroup(created);
    } catch (createError) {
      setActionError(errorMessage(createError));
    } finally {
      setSaving(false);
    }
  };

  const toggleMember = (userId: number) => setMembers((current) =>
    current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]);

  return <main className="ptt" dir="rtl">
    <header className="ptt__header">
      <div><h1>קשר קולי קבוצתי</h1><p>שידור חי בלבד. אודיו אינו נשמר או נשלח כהודעה.</p></div>
      <button type="button" className="ptt__icon-button" onClick={() => void workspaceResource.refresh()} disabled={workspaceResource.loading || workspaceResource.refreshing} aria-label="רענון"><RefreshCw size={18} /></button>
    </header>
    <ResourceState error={workspaceResource.error} loading={workspaceResource.loading} refreshing={workspaceResource.refreshing} empty={groups.length === 0} onRetry={() => void workspaceResource.refresh()} loadingLabel="טוען קבוצות קשר…" emptyLabel="אין קבוצות קשר זמינות." />
    {actionError && <p className="ptt__error" role="alert">{actionError}</p>}
    {selectedGroup?.id === voiceRemovalWarningGroupId && <p className="ptt__error" role="alert">הסרת החברים נשמרה, אך לא ניתן לוודא את ניתוקם: הם עלולים להישאר מחוברים או להתחבר שוב. אם נדרשת חסימה מיידית, פנו למנהל המערכת.</p>}
    {!workspaceResource.loading && groups.length === 0 ? <section className="ptt__empty">{canManageGroups && <><input value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} placeholder="שם קבוצה חדשה" disabled={saving} /><button type="button" onClick={() => void createGroup()} disabled={saving || !newGroupName.trim()}>צור קבוצה</button></>}</section> : groups.length > 0 ? <div className="ptt__layout">
      <aside className="ptt__groups"><h2>קבוצות</h2>{groups.map((group) => <button type="button" key={group.id} className={group.id === selectedGroupId ? "ptt__group ptt__group--active" : "ptt__group"} onClick={() => void selectGroup(group)} disabled={saving}>{group.name}<small>{group.members.length} חברים</small></button>)}</aside>
      {selectedGroup ? <section className="ptt__conversation">
        <h2>{selectedGroup?.name}</h2>
        <p className="ptt__state"><Users size={16} /> {reconnecting ? "הקשר נותק זמנית, מתחבר/ת מחדש…" : connected ? `מחובר/ת · ${activeSpeakers.length ? `מדברים: ${activeSpeakers.join(", ")}` : "ממתין/ה לשידור"}` : "לא מחובר/ת לחדר"}</p>
        {!connected && <button type="button" className="ptt__join" onClick={() => void joinSelectedGroup()} disabled={connecting}>{connecting ? "מתחבר/ת…" : "התחבר/י לקשר"}</button>}
        <button type="button" className={transmitting ? "ptt__transmit ptt__transmit--recording" : "ptt__transmit"} onPointerDown={() => void startTransmission()} onPointerUp={stopTransmission} onPointerLeave={stopTransmission} onPointerCancel={stopTransmission} disabled={connecting || reconnecting} aria-pressed={transmitting}><Mic size={28} />{transmitting ? "משדר/ת — שחררו לסיום" : connected ? "לחצו והחזיקו כדי לדבר" : "התחברו כדי לדבר"}</button>
        {connected && <button type="button" className="ptt__leave" onClick={() => void disconnect()}><Radio size={16} /> נתק/י קשר</button>}
      </section> : <section className="ptt__conversation"><p role="status">הקבוצה שנבחרה אינה זמינה. בחרו קבוצה מהרשימה.</p></section>}
      {canManageGroups && selectedGroup && <aside className="ptt__manage"><h2>ניהול קבוצה</h2><input value={groupName} onChange={(event) => setGroupName(event.target.value)} aria-label="שם הקבוצה" disabled={saving} />{users.map((member) => <label key={member.user_id}><input type="checkbox" checked={members.includes(member.user_id)} onChange={() => toggleMember(member.user_id)} disabled={saving} />{member.display_name || member.username}</label>)}{removingMembers && <p role="status">חברים שהוסרו עשויים להתחבר מחדש לזמן מוגבל עם פרטי קשר קיימים.</p>}{groupChanged && <p role="alert">הקבוצה השתנתה מאז פתיחת העריכה. כדי להימנע מדריסת שינויים, טענו את הנתונים המעודכנים.</p>}{groupChanged && <button type="button" onClick={() => { setEditingBase(selectedGroup); setGroupName(selectedGroup.name); setMembers(selectedGroup.members); setActionError(null); }}>טען נתונים מעודכנים</button>}<button type="button" onClick={() => void saveGroup()} disabled={saving || groupChanged || !!workspaceResource.error || workspaceResource.refreshing || !groupName.trim()}>שמור חברים ושם</button><hr /><input value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} placeholder="שם קבוצה חדשה" disabled={saving} /><button type="button" onClick={() => void createGroup()} disabled={saving || !newGroupName.trim()}>צור קבוצה</button></aside>}
    </div> : null}
  </main>;
}
