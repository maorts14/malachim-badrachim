import { setTheme, useTheme } from "./useTheme";
import "./Theme.css";

const Theme: React.FC = () => {
  const theme = useTheme();

  return (
    <button type="button" aria-label={theme === "light" ? "עבור לעיצוב כהה" : "עבור לעיצוב בהיר"} onClick={() => setTheme(theme === "light" ? "dark" : "light")} className="theme-switcher">
      {theme === "light" ? "🌙" : "☀️"}
    </button>
  );
};

export default Theme;
