import { useState } from "react";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Textarea } from "../../../shared/components/FormField.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { formatDate, formatDateTime } from "../../../shared/utilities/datetime.js";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { leaveApi } from "../api.js";
import { EVENT, categoryOf, days, statusOf } from "../leave-format.js";
import styles from "../Leave.module.css";

// One request: facts, the chronological timeline and conversation, and
// attachments. Message text is rendered as text (React escapes it), never
// as HTML. Internal notes only arrive for staff — the server filters them.
export function RequestSummary({ request, staff = false }) {
  const s = statusOf({ ...request, review_stage: request.reviewStage, decided_at: request.decidedAt });
  return (
    <div className={styles.section}>
      <div className={styles.header}>
        <h3 className={styles.sectionTitle}>{categoryOf(request)} · {days(request.durationDays)}</h3>
        <StatusBadge tone={s.tone} label={s.label} />
      </div>
      {!staff && <p className={styles.meta}>{s.help}</p>}
      <dl className={styles.facts}>
        <dt>Dates</dt><dd>{formatDate(request.startDate)} – {formatDate(request.endDate)}{request.halfDay ? " (half day)" : ""}</dd>
        {request.reason && <><dt>Reason</dt><dd>{request.reason}</dd></>}
        {request.handoverNotes && <><dt>Handover</dt><dd>{request.handoverNotes}</dd></>}
        {request.decisionReason && <><dt>Decision note</dt><dd>{request.decisionReason}</dd></>}
        {request.cancellationReason && <><dt>Cancellation reason</dt><dd>{request.cancellationReason}</dd></>}
        {request.assignedReviewer && <><dt>Reviewer</dt><dd>{request.assignedReviewer.name} (Upper Management)</dd></>}
      </dl>
    </div>
  );
}

export function RequestThread({ request, staff = false, onChanged }) {
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function send(event) {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await leaveApi.message(request.id, { body: text.trim(), internal: staff && internal });
      setText("");
      await onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function download(a) {
    try {
      await downloadBlob(await leaveApi.attachment(request.id, a.id), a.filename || "attachment");
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Activity and messages</h3>
      <ol className={styles.timeline}>
        {request.messages.map((m) => (
          <li key={m.id}>
            {m.kind === "EVENT" ? (
              <div className={styles.event}>
                <strong>{EVENT[m.eventType] ?? "Updated"}</strong>
                <span>{formatDateTime(m.createdAt)}{m.authorName ? ` · ${m.authorName}` : ""}</span>
                {m.body && <span className={styles.bubble}>{m.body}</span>}
              </div>
            ) : (
              <div className={[styles.bubble, m.internal ? styles.bubbleInternal : "", m.mine ? styles.bubbleMine : ""].join(" ")}>
                <div className={styles.bubbleHead}>
                  <strong>{m.authorName ?? "D-set"}</strong>
                  <span>{formatDateTime(m.createdAt)}</span>
                  {m.kind === "CLARIFICATION" && <span>Question</span>}
                  {m.kind === "RESPONSE" && <span>Answer</span>}
                  {m.internal && <span>Internal note — not visible to the employee</span>}
                </div>
                {m.body}
              </div>
            )}
          </li>
        ))}
      </ol>
      {request.attachments.length > 0 && (
        <ul className={styles.list} aria-label="Attachments">
          {request.attachments.map((a) => (
            <li key={a.id} className={styles.row}>
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{a.filename || "Attachment"}</span>
                <span className={styles.meta}>{Math.ceil(a.sizeBytes / 1024)} KB · {formatDateTime(a.createdAt)}{a.internal ? " · internal" : ""}</span>
              </span>
              <Button variant="secondary" onClick={() => download(a)}>Download</Button>
            </li>
          ))}
        </ul>
      )}
      {request.can?.message && (
        <form className={styles.section} onSubmit={send}>
          <FormField label={staff && internal ? "Internal note" : "Message"} htmlFor={`msg-${request.id}`}>
            <Textarea id={`msg-${request.id}`} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} />
          </FormField>
          <div className={styles.formActions}>
            {staff && request.can.note && (
              <label className={styles.check}>
                <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note (staff only)
              </label>
            )}
            <Button type="submit" variant="secondary" loading={busy} disabled={!text.trim()}>{staff && internal ? "Add note" : "Send message"}</Button>
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
        </form>
      )}
    </div>
  );
}
