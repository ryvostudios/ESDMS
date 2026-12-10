import { useEffect, useId, useState } from "react";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { helpApi } from "./help-api.js";
import styles from "./HelpEditor.module.css";

const AUDIENCE = { ALL: "All signed-in users", EMPLOYEE: "Employees", HR: "HR guidance", IT: "IT guidance" };
const EMPTY = { title: "", body: "", moduleId: null, audience: "ALL" };
const fields = ({ title, body, moduleId, audience }) => ({ title, body, moduleId, audience });

export function HelpEditor() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [data, setData] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    helpApi.editor(filter).then(({ data: result }) => {
      if (active) { setData(result); setError(""); }
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [filter]);

  function changed(article) {
    setActiveId(article.id);
    setMessage(`Article ${article.state === "DRAFT" ? "draft saved" : article.state.toLowerCase()}.`);
    setData((current) => ({
      ...current,
      articles: [article, ...current.articles.filter(({ id }) => id !== article.id)],
    }));
  }

  if (!data) return error ? <ErrorState message={error} /> : <LoadingState />;
  return (
    <div className={styles.editor}>
      <section aria-label="Manage help articles">
        <form className={styles.controls} onSubmit={(event) => { event.preventDefault(); setFilter(search.trim()); }}>
          <Input aria-label="Search help article titles" maxLength={80} value={search} onChange={(event) => setSearch(event.target.value)} />
          <Button variant="secondary" type="submit">Search articles</Button>
          <Button onClick={() => setActiveId("new")}>New article</Button>
        </form>
        {error && <ErrorState message={error} />}
        {message && <p role="status">{message}</p>}
        {!data.articles.length && <p>No articles found.</p>}
        <ul className={styles.articleList}>
          {data.articles.map((item) => (
            <li key={item.id}><Button variant="ghost" onClick={() => setActiveId(item.id)}>{item.title} · {item.state.toLowerCase()}</Button></li>
          ))}
        </ul>
      </section>
      {activeId && <ArticleForm key={activeId} id={activeId} config={data} onChanged={changed} />}
    </div>
  );
}

function ArticleForm({ id, config, onChanged }) {
  const prefix = useId();
  const isNew = id === "new";
  const [draft, setDraft] = useState(EMPTY);
  const [history, setHistory] = useState(isNew ? [] : null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    if (isNew) return undefined;
    let active = true;
    helpApi.history(id).then(({ data }) => {
      if (active) { setHistory(data); setDraft(fields(data[0])); }
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [id, isNew]);

  async function save(state) {
    setSaving(true);
    setError("");
    try {
      const { data } = isNew ? await helpApi.create(draft) :
        await helpApi.save(id, { revision: history[0].revision, state, content: state === "ARCHIVED" ? fields(history[0]) : draft });
      if (!isNew) {
        setHistory((previous) => [data, ...previous].slice(0, 25));
        setDraft(fields(data));
      }
      setConfirmArchive(false);
      onChanged(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  if (!history) return error ? <ErrorState message={error} /> : <LoadingState />;
  const missingContent = !draft.title.trim() || !draft.body.trim();
  const patch = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  return (
    <section className={styles.panel}>
      <h2>{isNew ? "New help article" : draft.title}</h2>
      <form onSubmit={(event) => { event.preventDefault(); save("DRAFT"); }}>
        <FormField label="Title" htmlFor={`${prefix}-title`} required>
          <Input id={`${prefix}-title`} value={draft.title} maxLength={120} onChange={(event) => patch("title", event.target.value)} />
        </FormField>
        <FormField label="Content" htmlFor={`${prefix}-body`} hint="Use plain text, short paragraphs and line breaks." required>
          <Textarea id={`${prefix}-body`} rows={7} maxLength={6000} value={draft.body} onChange={(event) => patch("body", event.target.value)} />
        </FormField>
        <div className={styles.controls}>
          <FormField label="Module" htmlFor={`${prefix}-module`}>
            <Select id={`${prefix}-module`} value={draft.moduleId ?? ""} onChange={(event) => patch("moduleId", event.target.value || null)}>
              <option value="">General help</option>
              {config.modules.map((module) => <option key={module.id} value={module.id}>{module.name}</option>)}
            </Select>
          </FormField>
          <FormField label="Audience" htmlFor={`${prefix}-audience`}>
            <Select id={`${prefix}-audience`} value={draft.audience} onChange={(event) => patch("audience", event.target.value)}>
              {config.audiences.map((role) => <option key={role} value={role}>{AUDIENCE[role]}</option>)}
            </Select>
          </FormField>
        </div>
        <div className={styles.controls}>
          <Button type="submit" loading={saving} disabled={missingContent}>Save draft</Button>
          {!isNew && history[0].state !== "ARCHIVED" && (
            <>
              <Button variant="secondary" disabled={saving || missingContent} onClick={() => save("PUBLISHED")}>Publish</Button>
              <Button variant="secondary" disabled={saving} onClick={() => setConfirmArchive(true)}>Archive</Button>
            </>
          )}
          {confirmArchive && (
            <>
              <Button disabled={saving} onClick={() => save("ARCHIVED")}>Confirm archive</Button>
              <Button variant="secondary" onClick={() => setConfirmArchive(false)}>Cancel</Button>
            </>
          )}
        </div>
      </form>
      {error && <ErrorState message={error} />}
      <details><summary>Preview</summary><h3>{draft.title}</h3><p className={styles.body}>{draft.body}</p></details>
      {!isNew && (
        <details><summary>Version history</summary>
          <ol>{history.map((version) => (
            <li key={version.revision}><details>
              <summary>Revision {version.revision} · {version.state.toLowerCase()} · {formatDateTime(version.createdAt)}</summary>
              <h3>{version.title}</h3><p className={styles.body}>{version.body}</p>
              <Button variant="secondary" onClick={() => setDraft(fields(version))}>Copy to draft</Button>
            </details></li>
          ))}</ol>
        </details>
      )}
    </section>
  );
}
