import styles from "./Charts.module.css";
import { TONE } from "./chart-tones.js";

// Small dependency-free SVG/CSS charts (V2-ADR-012: no chart library).
// Every chart has a caption, a text legend with values and a table, so it
// never relies on colour alone and reads well on a phone.

const COLOR = { present: "#1f8a4c", absent: "#c43d3d", on_leave: "#2f6fd6", on_rotation: "#7a4fd0", off_duty: "#6b7785", other: "#a0782b",
  planned_leave: "url(#pl)", planned_rotation: "url(#pr)", unmarked: "#d9921a", not_enrolled: "#b9c1ca", unknown: "url(#un)" };

function DataTable({ head, rows }) {
  return (
    <details className={styles.details}>
      <summary>Show as table</summary>
      <table className={styles.table}>
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
      </table>
    </details>
  );
}

// segments: [{ key, label, value }] — mutually exclusive parts of `total`.
export function DonutChart({ segments, caption, centerLabel = "employees" }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (!total) return <p className={styles.empty}>{caption ? `${caption}: ` : ""}no employees in this selection.</p>;
  const r = 52;
  const c = 2 * Math.PI * r;
  // Arc start offsets, computed up front (no mutation during render).
  const arcs = segments.filter((s) => s.value).map((s, i, list) => ({ ...s, len: (s.value / total) * c,
    start: list.slice(0, i).reduce((sum, x) => sum + (x.value / total) * c, 0) }));
  return (
    <figure className={styles.chart} style={{ margin: 0 }}>
      <div className={styles.donutWrap}>
        <svg className={styles.donut} viewBox="0 0 140 140" role="img" aria-label={`${caption}: ${segments.filter((s) => s.value).map((s) => `${s.label} ${s.value}`).join(", ")}`}>
          <defs>
            <pattern id="pl" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#9fbcec" /><rect width="3" height="6" fill="#2f6fd6" /></pattern>
            <pattern id="pr" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#c6b4ec" /><rect width="3" height="6" fill="#7a4fd0" /></pattern>
            <pattern id="un" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#fff" /><rect width="2" height="6" fill="#b9c1ca" /></pattern>
          </defs>
          <circle cx="70" cy="70" r={r} fill="none" stroke="var(--color-bg)" strokeWidth="20" />
          {arcs.map((s) => <circle key={s.key} cx="70" cy="70" r={r} fill="none" stroke={COLOR[s.key] ?? "var(--color-primary)"} strokeWidth="20"
            strokeDasharray={`${s.len} ${c - s.len}`} strokeDashoffset={-s.start} transform="rotate(-90 70 70)" />)}
          <text x="70" y="70" textAnchor="middle" className={styles.donutTotal}>{total}</text>
          <text x="70" y="88" textAnchor="middle" className={styles.donutLabel}>{centerLabel}</text>
        </svg>
        <ul className={styles.legend}>
          {segments.map((s) => (
            <li key={s.key}><span className={[styles.swatch, TONE[s.key]].join(" ")} aria-hidden="true" />{s.label}<strong>{s.value}</strong></li>
          ))}
        </ul>
      </div>
      {caption && <figcaption className={styles.caption}>{caption}. Each employee is counted once.</figcaption>}
      <DataTable head={["Status", "Employees", "Share"]} rows={segments.map((s) => [s.label, s.value, `${Math.round((s.value / total) * 100)}%`])} />
    </figure>
  );
}

// rows: [{ label, total, segments: [{ key, label, value }], marker? }]
export function StackedBars({ rows, caption, unit = "employees" }) {
  if (!rows.length) return <p className={styles.empty}>Nothing to show for this selection.</p>;
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <figure className={styles.chart} style={{ margin: 0 }}>
      <ul className={styles.rows}>
        {rows.map((r) => (
          <li key={r.label}>
            <div className={styles.rowHead}><span>{r.label}</span><span>{r.segments.map((s) => `${s.label} ${s.value}`).join(" · ")}{r.note ? ` · ${r.note}` : ""}</span></div>
            <div className={styles.track} style={{ width: `${(r.total / max) * 100}%` }} aria-hidden="true">
              {r.segments.map((s) => <span key={s.key} className={TONE[s.key]} style={{ width: `${r.total ? (s.value / r.total) * 100 : 0}%` }} />)}
              {r.marker !== undefined && r.marker !== null && <i className={styles.marker} style={{ left: `${Math.min(100, (r.marker / Math.max(r.total, 1)) * 100)}%` }} />}
            </div>
          </li>
        ))}
      </ul>
      {caption && <figcaption className={styles.caption}>{caption}</figcaption>}
      <DataTable head={["", ...rows[0].segments.map((s) => s.label), `Total ${unit}`]} rows={rows.map((r) => [r.label, ...r.segments.map((s) => s.value), r.total])} />
    </figure>
  );
}

// points: [{ label, segments: [{ key, label, value }] }] — one column per day.
export function TrendColumns({ points, caption }) {
  if (!points.length) return <p className={styles.empty}>No finalized attendance in this period.</p>;
  const max = Math.max(1, ...points.map((p) => p.segments.reduce((s, x) => s + x.value, 0)));
  return (
    <figure className={styles.chart} style={{ margin: 0 }}>
      <div className={styles.columns} role="img" aria-label={`${caption}. Use the table below for exact values.`}>
        {points.map((p) => (
          <div key={p.label} className={styles.column} title={`${p.label}: ${p.segments.map((s) => `${s.label} ${s.value}`).join(", ")}`}>
            {p.segments.map((s) => <span key={s.key} className={TONE[s.key]} style={{ height: `${(s.value / max) * 100}%` }} />)}
          </div>
        ))}
      </div>
      <div className={styles.axis}><span>{points[0].label}</span><span>{points.at(-1).label}</span></div>
      {caption && <figcaption className={styles.caption}>{caption}</figcaption>}
      <DataTable head={["Date", ...points[0].segments.map((s) => s.label)]} rows={points.map((p) => [p.label, ...p.segments.map((s) => s.value)])} />
    </figure>
  );
}

export function Legend({ items }) {
  return <ul className={styles.legend}>{items.map(([key, label]) => <li key={key}><span className={[styles.swatch, TONE[key]].join(" ")} aria-hidden="true" />{label}</li>)}</ul>;
}
