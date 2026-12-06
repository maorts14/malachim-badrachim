import { useState, type FC } from "react";
import { MapContainer, TileLayer, Marker, Popup, useMapEvents } from "react-leaflet";
import { divIcon } from "leaflet";
import "leaflet/dist/leaflet.css";

type MapProps = {
  onSelect?: (lat: number, lng: number) => void;
  initialCenter?: [number, number]; // [lat, lng]
  zoom?: number;
  height?: string | number;
  markers?: MapMarker[];
  selectedPosition?: [number, number] | null;
};

export type MapMarker = {
  id: string;
  latitude: number;
  longitude: number;
  label: string;
  kind: 'alert' | 'volunteer';
  color?: string;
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

const MapComponent: FC<MapProps> = ({
  onSelect,
  initialCenter = DEFAULT_CENTER,
  zoom = 13,
  height = "650px",
  markers = [],
  selectedPosition,
}) => {
  const [position, setPosition] = useState<[number, number] | null>(null);

  return (
    <div style={{ width: "100%", height }}>
      <MapContainer
        center={initialCenter}
        zoom={zoom}
        style={{ width: "100%", height: "100%" }}
      >
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <ClickableMarker
          position={selectedPosition === undefined ? position : selectedPosition}
          setPosition={setPosition}
          onClick={onSelect}
        />
        {markers.map((marker) => {
          if (marker.kind === 'alert') {
            const color = marker.color ?? '#D43A2F';
            return (
              <Marker
                key={marker.id}
                position={[marker.latitude, marker.longitude]}
                icon={divIcon({
                  className: '',
                  html: `<span style="align-items:center;background:${color};border:2px solid #fff;border-radius:50%;box-shadow:0 1px 4px rgb(0 0 0 / 35%);display:flex;height:30px;justify-content:center;width:30px"><svg aria-hidden="true" fill="none" height="19" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4" viewBox="0 0 24 24" width="19"><path d="M7 18v-6a5 5 0 0 1 10 0v6"/><path d="M5 18h14"/><path d="M2 12h1"/><path d="M21 12h1"/><path d="m5 4.5-.5-.5"/><path d="m19 4 .5.5"/></svg></span>`,
                  iconSize: [34, 34],
                  iconAnchor: [17, 17],
                })}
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
          label.style.fontSize = '24px';
          label.textContent = '👤';
          return (
            <Marker
              key={marker.id}
              position={[marker.latitude, marker.longitude]}
              icon={divIcon({
                className: '',
                html: label,
                iconSize: [24, 24],
                iconAnchor: [12, 24],
              })}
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
