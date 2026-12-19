import { useEffect, useState } from "react";
import { PageHeader } from "../../shared/components/PageHeader.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { Input } from "../../shared/components/FormField.jsx";
import { InstallButton, InstallInstructions } from "../../shared/pwa/InstallButton.jsx";
import { detectPlatform, usePwaState } from "../../shared/pwa/pwa-state.js";
import { usePublicContent } from "../../modules/cms/public-content.js";
import { helpApi } from "../../modules/cms/help-api.js";
import styles from "./HelpPage.module.css";

export function HelpPage() {
  const { installed, installing } = usePwaState();
  const content = usePublicContent();

  return (
    <>
      <PageHeader title="Help" description="Install D-set on this device and find support." />
      <section className={styles.card} aria-labelledby="help-install">
        <h2 id="help-install" className={styles.heading}>Install D-set</h2>
        {installed ? (
          <p className={styles.text}>D-set is running as an installed app on this device.</p>
        ) : (
          <>
            <p className={styles.text}>
              {installing
                ? "Your browser is installing D-set. It will appear in your apps when the browser finishes."
                : "Install D-set to open it from your home screen, Dock or Start menu in its own window."}
            </p>
            <InstallButton />
            <InstallInstructions platform={detectPlatform()} />
          </>
        )}
      </section>
      <section className={styles.card} aria-labelledby="help-support">
        <h2 id="help-support" className={styles.heading}>Support</h2>
        <p className={styles.text}>
          {content["support.help"] || "Contact your site administrator or the IT department for help with your account."}
        </p>
      </section>
      <HelpArticles />
    </>
  );
}

function HelpArticles() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [articles, setArticles] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    helpApi.published(filter).then(({ data }) => {
      if (active) { setArticles(data); setError(""); }
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [filter]);

  return (
    <section className={styles.card} aria-labelledby="help-articles">
      <h2 id="help-articles" className={styles.heading}>Help articles</h2>
      <form className={styles.search} onSubmit={(event) => { event.preventDefault(); setFilter(search.trim()); }}>
        <Input aria-label="Search help articles" value={search} maxLength={80} onChange={(event) => setSearch(event.target.value)} />
        <Button type="submit">Search</Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {!error && !articles && <p role="status">Loading articles…</p>}
      {articles?.length === 0 && <p>{filter ? "No matching articles." : "No help articles have been published for you yet."}</p>}
      {articles?.map(({ id, title, body }) => (
        <details key={id} className={styles.article}>
          <summary>{title}</summary>
          <p className={styles.articleText}>{body}</p>
        </details>
      ))}
    </section>
  );
}
