import { useEffect, useState, type FC } from "react";
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from "react-leaflet";
import { divIcon } from "leaflet";
import "leaflet/dist/leaflet.css";

type MapProps = {
  onSelect?: (lat: number, lng: number) => void;
  initialCenter?: [number, number]; // [lat, lng]
  zoom?: number;
  height?: string | number;
  markers?: MapMarker[];
  selectedPosition?: [number, number] | null;
  onMarkerSelect?: (marker: MapMarker) => void;
  focusRequest?: { latitude: number; longitude: number; id: number } | null;
};

export type MapMarker = {
  id: string;
  latitude: number;
  longitude: number;
  label: string;
  kind: 'alert' | 'volunteer';
  color?: string;
  priorityColor?: string;
  popup: {
    title: string;
    lines: { label: string; value: string }[];
  };
};

const DEFAULT_CENTER: [number, number] = [32.0853, 34.7818]; // Tel Aviv [lat, lng]

const ClickableMarker: FC<{
  position: [number, number] | null;
  onClick?: (lat: number, lng: number) => void;
  setPosition: (pos: [number, number]) => void;
}> = ({ position, onClick, setPosition }) => {
  const emojiIcon = divIcon({
    className: "", // no extra CSS class
    html: `<span style="font-size:32px; line-height:1; background:transparent;">🚩</span>`,
    iconSize: [32, 32],
    iconAnchor: [16, 32], // bottom center aligns with coordinates
  });

  useMapEvents({
    click(e) {
      if (!onClick) return;
      const coords: [number, number] = [e.latlng.lat, e.latlng.lng];
      setPosition(coords);
      onClick(coords[0], coords[1]);
    },
  });

  return position ? <Marker position={position} icon={emojiIcon} /> : null;
};

const EventFocus: FC<{ request: MapProps['focusRequest'] }> = ({ request }) => {
  const map = useMap();
  useEffect(() => {
    if (!request) return;
    map.flyTo([request.latitude, request.longitude], Math.max(map.getZoom(), 15), { animate: true, duration: 0.35 });
  }, [map, request?.id]);
  return null;
};

const ZoomTracker: FC<{ onZoomChange: (zoom: number) => void }> = ({ onZoomChange }) => {
  const map = useMap();
  useMapEvents({ zoomend: () => onZoomChange(map.getZoom()) });
  return null;
};

const MapComponent: FC<MapProps> = ({
  onSelect,
  initialCenter = DEFAULT_CENTER,
  zoom = 13,
  height = "650px",
  markers = [],
  selectedPosition,
  onMarkerSelect,
  focusRequest,
}) => {
  const [position, setPosition] = useState<[number, number] | null>(null);
  const [mapZoom, setMapZoom] = useState(zoom);
  const markerScale = mapZoom <= 8 ? 0.55 : mapZoom <= 10 ? 0.7 : mapZoom <= 12 ? 0.85 : 1;
  const eventSize = Math.round(30 * markerScale);
  const eventInnerSize = Math.round(21 * markerScale);
  const eventSvgSize = Math.max(10, Math.round(14 * markerScale));
  const volunteerSize = Math.max(13, Math.round(19 * markerScale));

  return (
    <div style={{ width: "100%", height }}>
      <MapContainer
        center={initialCenter}
        zoom={zoom}
        style={{ width: "100%", height: "100%" }}
      >
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <ZoomTracker onZoomChange={setMapZoom} />
        <ClickableMarker
          position={selectedPosition === undefined ? position : selectedPosition}
          setPosition={setPosition}
          onClick={onSelect}
        />
        <EventFocus request={focusRequest} />
        {markers.map((marker) => {
          if (marker.kind === 'alert') {
            const color = marker.color ?? '#D43A2F';
            const priorityColor = marker.priorityColor ?? color;
            return (
              <Marker
                key={marker.id}
                position={[marker.latitude, marker.longitude]}
                icon={divIcon({
                  className: '',
                  html: `<span style="align-items:center;background:${priorityColor};border:2px solid #fff;border-radius:50%;box-shadow:0 1px 4px rgb(0 0 0 / 35%);display:flex;height:${eventSize}px;justify-content:center;width:${eventSize}px"><span style="align-items:center;background:${color};border-radius:50%;display:flex;height:${eventInnerSize}px;justify-content:center;width:${eventInnerSize}px"><svg aria-hidden="true" fill="none" height="${eventSvgSize}" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" viewBox="0 0 24 24" width="${eventSvgSize}"><path d="M7 18v-6a5 5 0 0 1 10 0v6"/><path d="M5 18h14"/><path d="M2 12h1"/><path d="M21 12h1"/><path d="m5 4.5-.5-.5"/><path d="m19 4 .5.5"/></svg></span></span>`,
                  iconSize: [eventSize + 4, eventSize + 4],
                  iconAnchor: [(eventSize + 4) / 2, (eventSize + 4) / 2],
                })}
                eventHandlers={{ click: () => onMarkerSelect?.(marker) }}
              >
                <Popup>
                  <section className="map-marker-popup" dir="rtl">
                    <strong>{marker.popup.title}</strong>
                    <dl>
                      {marker.popup.lines.map((line) => (
                        <div key={line.label}>
                          <dt>{line.label}</dt>
                          <dd>{line.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                </Popup>
              </Marker>
            );
          }
          const label = document.createElement('span');
          label.title = marker.label;
          label.style.fontSize = `${volunteerSize}px`;
          label.textContent = '👤';
          return (
            <Marker
              key={marker.id}
              position={[marker.latitude, marker.longitude]}
              icon={divIcon({
                className: '',
                html: label,
                iconSize: [volunteerSize, volunteerSize],
                iconAnchor: [volunteerSize / 2, volunteerSize],
              })}
              eventHandlers={{ click: () => onMarkerSelect?.(marker) }}
            >
              <Popup>
                <section className="map-marker-popup" dir="rtl">
                  <strong>{marker.popup.title}</strong>
                  <dl>
                    {marker.popup.lines.map((line) => (
                      <div key={line.label}>
                        <dt>{line.label}</dt>
                        <dd>{line.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>
    </div>
  );
};

export default MapComponent;
