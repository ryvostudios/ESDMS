import { useState } from "react";
import { Dialog } from "./Dialog.jsx";
import { Button } from "./Button.jsx";
import { FormField, Select, Textarea } from "./FormField.jsx";
import styles from "./Dialog.module.css";

// `choice` (optional): { label, options: [{ code, label }] } — a required
// selection passed to onConfirm as the second argument.
export function ReasonActionDialog({ open, onClose, title, message, confirmLabel, onConfirm, minLength = 1, choice = null }) {
  const [reason, setReason] = useState("");
  const [selected, setSelected] = useState("");
  const [fieldError, setFieldError] = useState(null);
  const [submitError, setSubmitError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  function handleClose() {
    setReason("");
    setSelected("");
    setFieldError(null);
    setSubmitError(null);
    onClose();
  }

  async function handleConfirm() {
    if (submitting) return;

    if (!reason.trim()) {
      setFieldError("A reason is required.");
      return;
    }
    if (choice && !selected) {
      setFieldError(`Choose ${choice.label.toLowerCase()}.`);
      return;
    }
    if (reason.trim().length < minLength) {
      setFieldError(`Please give at least ${minLength} characters.`);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);

    try {
      await onConfirm(reason.trim(), choice ? selected : undefined);
      handleClose();
    } catch (error) {
      setSubmitError(error.message || "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title={title} labelledBy="reason-action-title">
      <p className={styles.message}>{message}</p>
      {choice && (
        <FormField label={choice.label} htmlFor="action-choice" required>
          <Select id="action-choice" value={selected} onChange={(event) => { setSelected(event.target.value); if (fieldError) setFieldError(null); }} disabled={submitting}>
            <option value="">Select…</option>
            {choice.options.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
          </Select>
        </FormField>
      )}
      <FormField label="Reason" htmlFor="action-reason" required error={fieldError}>
        <Textarea
          id="action-reason"
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            if (fieldError) setFieldError(null);
          }}
          disabled={submitting}
          rows={3}
        />
      </FormField>
      {submitError && (
        <p className={styles.errorMessage} role="alert">
          {submitError}
        </p>
      )}
      <div className={styles.actions}>
        <Button variant="secondary" onClick={handleClose} disabled={submitting}>
          Cancel
        </Button>
        <Button variant="danger" onClick={handleConfirm} loading={submitting}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
