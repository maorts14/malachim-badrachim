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
  const [memberSearch, setMemberSearch] = useState("");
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
  const canManageGroups = user?.role === "manager" || user?.role === "emergency_dispatcher";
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

  const deleteGroup = async () => {
    if (!selectedGroup || !window.confirm(`למחוק את הקבוצה "${selectedGroup.name}"?`)) return;
    setSaving(true);
    setActionError(null);
    try {
      await rescueApi.deleteGroup(selectedGroup.id);
      await disconnect();
      setSelectedGroupId(null);
      setEditingBase(null);
      workspaceResource.update((current) => ({ groups: (current?.groups ?? []).filter((group) => group.id !== selectedGroup.id), users: current?.users ?? [] }));
      await workspaceResource.refresh();
    } catch (deleteError) {
      setActionError(errorMessage(deleteError));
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
    {!workspaceResource.loading && <div className="ptt__layout">
      <aside className="ptt__groups">
        <div className="ptt__section-heading"><h2>קבוצות</h2><span>{groups.length}</span></div>
        <div className="ptt__group-list">{groups.map((group) => <button type="button" key={group.id} className={group.id === selectedGroupId ? "ptt__group ptt__group--active" : "ptt__group"} onClick={() => void selectGroup(group)} disabled={saving}><span className="ptt__group-icon"><Radio size={17} /></span><span className="ptt__group-copy"><strong>{group.name}</strong><small>{group.members.length} חברים</small></span></button>)}</div>
        {canManageGroups && <div className="ptt__create"><label htmlFor="ptt-new-group">קבוצה חדשה</label><div className="ptt__create-row"><input id="ptt-new-group" value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} placeholder="שם קבוצה חדשה" disabled={saving} /><button type="button" onClick={() => void createGroup()} disabled={saving || !newGroupName.trim()}>צור קבוצה</button></div></div>}
      </aside>
      {selectedGroup ? <section className="ptt__conversation">
        <div className="ptt__conversation-top"><span className="ptt__eyebrow">ערוץ קשר</span><h2>{selectedGroup.name}</h2><p className="ptt__member-count"><Users size={15} /> {selectedGroup.members.length} חברים בקבוצה</p></div>
        <div className="ptt__radio-controls">
          <p className={connected ? "ptt__state ptt__state--connected" : "ptt__state"}><span className="ptt__status-dot" />{reconnecting ? "הקשר נותק זמנית, מתחבר/ת מחדש…" : connected ? `מחובר/ת · ${activeSpeakers.length ? `מדברים: ${activeSpeakers.join(", ")}` : "ממתין/ה לשידור"}` : "לא מחובר/ת לחדר"}</p>
          <button type="button" className={transmitting ? "ptt__transmit ptt__transmit--recording" : "ptt__transmit"} onPointerDown={() => void startTransmission()} onPointerUp={stopTransmission} onPointerLeave={stopTransmission} onPointerCancel={stopTransmission} disabled={connecting || reconnecting} aria-pressed={transmitting}><Mic size={34} /><span>{transmitting ? "משדר/ת — שחררו לסיום" : connected ? "לחצו והחזיקו כדי לדבר" : "התחברו כדי לדבר"}</span></button>
          {!connected ? <button type="button" className="ptt__join" onClick={() => void joinSelectedGroup()} disabled={connecting}>{connecting ? "מתחבר/ת…" : "התחבר/י לקשר"}</button> : <button type="button" className="ptt__leave" onClick={() => void disconnect()}><Radio size={16} /> נתק/י קשר</button>}
        </div>
      </section> : <section className="ptt__conversation ptt__conversation--empty"><Radio size={30} /><p role="status">{groups.length ? "הקבוצה שנבחרה אינה זמינה. בחרו קבוצה מהרשימה." : "צרו קבוצה כדי להתחיל בקשר."}</p></section>}
      {canManageGroups && selectedGroup && <aside className="ptt__manage">
        <div className="ptt__manage-heading"><h2>ניהול קבוצה</h2><p>עריכת פרטי הקבוצה והחברים בה</p></div>
        <div className="ptt__field"><label htmlFor="ptt-group-name">שם הקבוצה</label><input id="ptt-group-name" value={groupName} onChange={(event) => setGroupName(event.target.value)} disabled={saving} /></div>
        <div className="ptt__members-heading"><span>חברי הקבוצה</span><span>{members.length} נבחרו</span></div>
        <input className="ptt__search" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder="חיפוש לפי שם" aria-label="חיפוש חברים" />
        <div className="ptt__members">{users.filter((member) => `${member.display_name} ${member.username}`.toLocaleLowerCase().includes(memberSearch.toLocaleLowerCase().trim())).map((member) => <label key={member.user_id} className="ptt__member"><span className="ptt__member-avatar" aria-hidden="true">{(member.display_name || member.username).charAt(0).toUpperCase()}</span><span className="ptt__member-name">{member.display_name || member.username}</span><input type="checkbox" checked={members.includes(member.user_id)} onChange={() => toggleMember(member.user_id)} disabled={saving} /></label>)}</div>
        {removingMembers && <p className="ptt__notice" role="status">חברים שהוסרו עשויים להתחבר מחדש לזמן מוגבל עם פרטי קשר קיימים.</p>}
        {groupChanged && <p className="ptt__notice" role="alert">הקבוצה השתנתה מאז פתיחת העריכה. כדי להימנע מדריסת שינויים, טענו את הנתונים המעודכנים.</p>}
        {groupChanged && <button type="button" className="ptt__secondary" onClick={() => { setEditingBase(selectedGroup); setGroupName(selectedGroup.name); setMembers(selectedGroup.members); setActionError(null); }}>טען נתונים מעודכנים</button>}
        <div className="ptt__manage-actions"><button type="button" className="ptt__save" onClick={() => void saveGroup()} disabled={saving || groupChanged || !!workspaceResource.error || workspaceResource.refreshing || !groupName.trim()}>שמור חברים ושם</button><button type="button" className="ptt__delete" onClick={() => void deleteGroup()} disabled={saving}>מחק קבוצה</button></div>
      </aside>}
    </div>}

  </main>;
}
