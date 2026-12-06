import { type FC, useState } from "react";
import { X } from "lucide-react";
import { setTheme, useTheme, type ThemeChoice } from "../Theme/useTheme";
import "./SettingsModal.css";

type Props = {
  open: boolean;
  onClose: () => void;
};

const SettingsModal: FC<Props> = ({ open, onClose }) => {
  const theme = useTheme();
  if (!open) return null;

  return <SettingsContent initialTheme={theme} onClose={onClose} />;
};

const SettingsContent: FC<{ initialTheme: ThemeChoice; onClose: () => void }> = ({ initialTheme, onClose }) => {
  const [theme, setSelectedTheme] = useState(initialTheme);

  return (
    <div className="settings-modal-overlay" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        {/* HEADER */}
        <div className="settings-modal-header">
          <button
            type="button"
            className="settings-modal-close-btn"
            onClick={onClose}
            aria-label="סגור"
          >
            <X size={20} />
          </button>
          <h2 className="settings-modal-title">הגדרות</h2>
        </div>

        {/* BODY */}
        <div className="settings-modal-body">
          <div className="settings-item">
            <label className="settings-label" htmlFor="dashboard-theme">עיצוב</label>
            <select id="dashboard-theme" className="settings-input" value={theme} onChange={(event) => setSelectedTheme(event.target.value as ThemeChoice)}>
              <option value="light">בהיר</option>
              <option value="dark">כהה</option>
            </select>
          </div>

          <div className="settings-item">
            <span className="settings-label">שפה</span>
            <span>עברית</span>
          </div>
          <p dir="rtl">שינוי שפה והגדרות התראות וצליל אינם זמינים כרגע.</p>
        </div>

        {/* FOOTER */}
        <div className="settings-modal-footer">
          <button type="button" className="btn-primary" onClick={() => { setTheme(theme); onClose(); }}>
            שמור
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            סגור
          </button>
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;
