import { useEffect, useRef, useState, type FormEvent } from 'react';
import './EventModal.css';
import MapComponent from '../Map/Map';
import { isApiError, rescueApi, type GeocodingResult } from '../../services/api';

type Props = { open: boolean; onClose: () => void };
const pendingCreationKey = 'pending-incident-creation-v1';

export default function EventsModal({ open, onClose }: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const [addressResults, setAddressResults] = useState<GeocodingResult[]>([]);
  const [addressSearching, setAddressSearching] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [mapFocus, setMapFocus] = useState<{ latitude: number; longitude: number; id: number } | null>(null);
  const addressSessionToken = useRef(crypto.randomUUID());
  const selectedAddress = useRef(false);
  const lat = Number(latitude);
  const lng = Number(longitude);
  const selectedPosition: [number, number] | null = latitude !== '' && longitude !== ''
    && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? [lat, lng] : null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setSaving(true); setError(null); setFieldErrors({});
      const payload = { title, description, address, latitude: Number(latitude), longitude: Number(longitude), priority };
      const fingerprint = JSON.stringify(payload);
      const saved = sessionStorage.getItem(pendingCreationKey);
      const pending = saved ? JSON.parse(saved) as { fingerprint: string; requestId: string } : null;
      const requestId = pending?.fingerprint === fingerprint ? pending.requestId : crypto.randomUUID();
      sessionStorage.setItem(pendingCreationKey, JSON.stringify({ fingerprint, requestId }));
      await rescueApi.createAlert(payload, requestId);
      sessionStorage.removeItem(pendingCreationKey);
      onClose();
      window.location.assign('/events-table');
    } catch (submitError) {
      setError(isApiError(submitError) && submitError.status < 500
        ? submitError.message
        : 'לא ניתן לאשר אם האירוע נוצר. אפשר לנסות שוב עם אותם פרטים או לבדוק ברשימת האירועים לפני שינוי הפרטים.');
      if (isApiError(submitError)) setFieldErrors(submitError.fieldErrors);
    } finally { setSaving(false); }
  };

  const searchAddress = async (query = address.trim()) => {
    if (!query) return;
    setAddressSearching(true); setAddressError(null); setAddressResults([]);
    try {
      const response = await rescueApi.searchAddress(query, addressSessionToken.current);
      setAddressResults(response.results);
      if (response.results.length === 0) setAddressError('לא נמצאה כתובת. אפשר לבחור נקודה במפה או להזין קואורדינטות.');
    } catch {
      setAddressError('חיפוש הכתובת אינו זמין כרגע. אפשר לבחור נקודה במפה או להזין קואורדינטות.');
    } finally { setAddressSearching(false); }
  };

  const findNearbyAddress = async () => {
    if (!selectedPosition) return;
    setAddressSearching(true); setAddressError(null);
    try {
      const response = await rescueApi.reverseAddress(selectedPosition[0], selectedPosition[1]);
      if (response.result) {
        setAddress(response.result.label);
        setAddressResults([]);
      } else {
        setAddressError('לא נמצאה כתובת במרחק של עד 200 מטר מהנקודה.');
      }
    } catch {
      setAddressError('איתור הכתובת אינו זמין כרגע.');
    } finally { setAddressSearching(false); }
  };

  const selectAddress = async (result: GeocodingResult) => {
    setAddressSearching(true); setAddressError(null);
    try {
      const selected = result.id
        ? (await rescueApi.retrieveAddress(result.id, addressSessionToken.current)).result
        : result;
      if (selected.latitude === undefined || selected.longitude === undefined) throw new Error('The selected address has no coordinates.');
      selectedAddress.current = true;
      const localLabel = selected.local_label ?? result.local_label;
      setAddress(localLabel ? `${localLabel} — ${selected.label}` : selected.label);
      setLatitude(String(selected.latitude));
      setLongitude(String(selected.longitude));
      setMapFocus((current) => ({ latitude: selected.latitude!, longitude: selected.longitude!, id: (current?.id ?? 0) + 1 }));
      setAddressResults([]);
      addressSessionToken.current = crypto.randomUUID();
    } catch {
      setAddressError('לא ניתן לבחור את הכתובת כרגע. אפשר לבחור נקודה במפה.');
    } finally { setAddressSearching(false); }
  };

  useEffect(() => {
    if (selectedAddress.current) { selectedAddress.current = false; return; }
    const query = address.trim();
    if (query.length < 3) {
      const timer = window.setTimeout(() => setAddressResults([]), 0);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => { void searchAddress(query); }, 350);
    return () => window.clearTimeout(timer);
  }, [address]);

  if (!open) return null;

  return <div className="modal-overlay" dir="rtl">
    <form className="modal" onSubmit={submit}>
      <div className="modal-header"><button type="button" className="close-btn" onClick={onClose} disabled={saving}>✕</button></div>
      <div className="modal-body">
        <div className="map-container"><MapComponent height="100%" initialCenter={[32.0853, 34.7818]} selectedPosition={selectedPosition} focusRequest={mapFocus} onSelect={(lat, lng) => { setLatitude(String(lat)); setLongitude(String(lng)); }} /></div>
        <div className="form-container">
          <h2 className="title">יצירת אירוע</h2>
          <p>לאחר יצירת האירוע יש לבחור מתנדבים לשיבוץ ולשליחת התראה.</p>
          {error && <p role="alert">{error}</p>}
          <label htmlFor="event-title">כותרת האירוע</label>
          <input id="event-title" required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="למשל: תאונת דרכים" />
          {fieldErrors.title && <p role="alert">{fieldErrors.title[0]}</p>}
          <label htmlFor="event-priority">עדיפות</label>
          <select id="event-priority" value={priority} onChange={(event) => setPriority(event.target.value as typeof priority)}><option value="LOW">נמוכה</option><option value="MEDIUM">בינונית</option><option value="HIGH">גבוהה</option><option value="CRITICAL">דחופה</option></select>
          <label htmlFor="event-address">כתובת או מקום</label>
          <div className="address-search-row"><input id="event-address" value={address} onChange={(event) => { selectedAddress.current = false; setAddress(event.target.value); setAddressError(null); }} placeholder="התחילו להקליד כתובת או מקום" autoComplete="off" /><span className="address-search-status" aria-live="polite">{addressSearching ? 'מחפש…' : ''}</span></div>
          {addressResults.length > 0 && <ul className="address-results" aria-label="תוצאות כתובת">{addressResults.map((result) => <li key={result.id ?? `${result.latitude},${result.longitude}`}><button type="button" onClick={() => void selectAddress(result)}>{result.local_label && <strong>{result.local_label}</strong>}<span>{result.label}</span></button></li>)}</ul>}
          {addressError && <p role="alert">{addressError}</p>}
          <label>מיקום — בחרו במפה או הזינו קואורדינטות</label>
          <div className="coords-row"><input type="number" required min={-90} max={90} step="any" value={latitude} onChange={(event) => setLatitude(event.target.value)} aria-label="קו רוחב" /><input type="number" required min={-180} max={180} step="any" value={longitude} onChange={(event) => setLongitude(event.target.value)} aria-label="קו אורך" /></div>
          <button type="button" className="add-address" disabled={addressSearching || !selectedPosition} onClick={() => void findNearbyAddress()}>אתר כתובת סמוכה לנקודה (עד 200 מ׳)</button>
          <small className="address-attribution">חיפוש כתובות: © Mapbox</small>
          {(fieldErrors.latitude || fieldErrors.longitude) && <p role="alert">{fieldErrors.latitude?.[0] ?? fieldErrors.longitude?.[0]}</p>}
          <label htmlFor="event-description">פרטי אירוע</label>
          <textarea id="event-description" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="הזן מידע" />
          {fieldErrors.description && <p role="alert">{fieldErrors.description[0]}</p>}
        </div>
      </div>
      <div className="modal-footer"><button type="button" className="btn-cancel" onClick={onClose} disabled={saving}>בטל</button><button className="btn primary" disabled={saving}>{saving ? 'יוצר…' : 'צור אירוע'}</button></div>
    </form>
  </div>;
}
