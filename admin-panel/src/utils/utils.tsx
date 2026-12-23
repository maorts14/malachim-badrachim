

/* eslint-disable react-refresh/only-export-components */
export function Timestamp({ value }: { value: string }) {
  if (!value) return <span className="situation__timestamp">—</span>;
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return <span className="situation__timestamp">{date.toLocaleString('he-IL')}</span>;
    }
  }
  const parts = value.split(" ");
  if (parts.length === 2) {
    return (
      <span className="situation__timestamp">
        <strong>{parts[0]}</strong> {parts[1]}
      </span>
    );
  }
  return <span className="situation__timestamp">{value}</span>;
}

/* ── Status ── */
export function StatusCell({ status }: { status: string }) {
  if (status === "מושבת" || status === "לא זמין" || status === "זמינות לא ידועה") {
    return <span className="situation__status--inactive">{status}</span>;
  }
  return <span className="situation__status">{status}</span>;
}

export function getInitials(name: string): string {
  return name.split(" ").map((n) => n[0]).join("").toUpperCase();
}
