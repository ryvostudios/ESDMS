import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { FormField, Input } from "../../../shared/components/FormField.jsx";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { attendanceApi } from "../api.js";
import styles from "../pages/Attendance.module.css";

export function CorrectionEvidence({ requestId, editable = false }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Evidence</Button>
      {open && <EvidenceDialog requestId={requestId} editable={editable} close={close} />}
    </>
  );
}

function EvidenceDialog({ requestId, editable, close }) {
  const titleId = useId();
  const fileId = useId();
  const [files, setFiles] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(null);
  const [removal, setRemoval] = useState(null);
  const inputRef = useRef(null);
  const imageRef = useRef(null);

  useEffect(() => {
    let active = true;
    attendanceApi.evidence(requestId).then(({ data }) => {
      if (active) setFiles(data);
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [requestId]);

  useEffect(() => {
    if (!preview) return undefined;
    const url = URL.createObjectURL(preview.blob);
    imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  async function perform(operation) {
    setError("");
    setBusy(true);
    try { await operation(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function upload(event) {
    event.preventDefault();
    if (!selection) return;
    if (selection.size > 5 * 1024 * 1024) {
      setError("Choose an image no larger than 5 MB.");
      return;
    }
    await perform(async () => {
      const body = new FormData();
      body.append("file", selection);
      const { data } = await attendanceApi.addEvidence(requestId, body);
      setFiles((current) => [...current, data]);
      setSelection(null);
      if (inputRef.current) inputRef.current.value = "";
    });
  }

  function remove(file) {
    return perform(async () => {
      const { data } = await attendanceApi.removeEvidence(requestId, file.id);
      setFiles((current) => current.map((item) => item.id === file.id ? data : item));
      if (preview?.id === file.id) setPreview(null);
      setRemoval(null);
    });
  }

  return (
    <Dialog open onClose={close} title="Correction evidence" labelledBy={titleId}>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!files && !error && <p role="status">Loading evidence…</p>}
      {files?.length === 0 && <p>No evidence uploaded.</p>}
      {files?.length > 0 && (
        <ul className={styles.roster}>
          {files.map((file) => (
            <li key={file.id} className={styles.card}>
              <strong className={styles.evidenceFilename}>{file.filename}</strong> · {new Date(file.createdAt).toLocaleString()}
              {file.removedAt ? <p>Removed {new Date(file.removedAt).toLocaleString()}</p> : (
                <div className={styles.statusButtons}>
                  <Button variant="secondary" disabled={busy} onClick={() => perform(async () => {
                    setPreview({ id: file.id, name: file.filename, blob: await attendanceApi.evidenceFile(requestId, file.id) });
                  })}>Preview</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => perform(async () => {
                    await downloadBlob(await attendanceApi.evidenceFile(requestId, file.id), file.filename);
                  })}>Download</Button>
                  {editable && <Button variant="secondary" disabled={busy} onClick={() => setRemoval(file.id)}>Remove</Button>}
                </div>
              )}
              {removal === file.id && (
                <div className={styles.statusButtons}>
                  <Button disabled={busy} onClick={() => remove(file)}>Confirm removal</Button>
                  <Button variant="secondary" onClick={() => setRemoval(null)}>Cancel</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview && <img ref={imageRef} className={styles.evidencePreview} alt={preview.name} />}
      {editable && files && files.length < 3 && (
        <form onSubmit={upload}>
          <FormField label="Upload evidence" htmlFor={fileId} hint="JPEG or PNG, up to 5 MB. Up to three uploads per request.">
            <Input ref={inputRef} id={fileId} type="file" accept="image/jpeg,image/png"
              onChange={(event) => setSelection(event.target.files?.[0] ?? null)} />
          </FormField>
          <Button type="submit" disabled={!selection} loading={busy}>Upload file</Button>
        </form>
      )}
    </Dialog>
  );
}
