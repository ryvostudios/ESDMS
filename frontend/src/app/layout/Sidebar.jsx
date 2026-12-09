import { useRef } from "react";
import { NavList } from "./NavList.jsx";
import { SidebarKineticBackground } from "./SidebarKineticBackground.jsx";
import { useCompanyLogo } from "../../modules/cms/company-logo.js";
import { CompanyMark } from "../../modules/cms/CompanyMark.jsx";
import { InstallButton } from "../../shared/pwa/InstallButton.jsx";
import styles from "./Sidebar.module.css";

export function Sidebar() {
  const logoUrl = useCompanyLogo();
  // The grid's own container is pointer-events:none, so it never receives
  // pointer events itself — the <aside> IS the real hit-testable owner
  // (brand + nav live inside it), so pointer tracking listens there
  // instead; see SidebarKineticBackground's interactionRef prop.
  const sidebarRef = useRef(null);

  return (
    <aside className={styles.sidebar} ref={sidebarRef}>
      <div className={styles.grid}>
        <SidebarKineticBackground interactionRef={sidebarRef} />
      </div>
      <div className={styles.brand}>
        <CompanyMark logoUrl={logoUrl} logoClassName={styles.brandLogo} fallbackClassName={styles.brandMark} />
        <span className={styles.brandText}>
          <span className={styles.brandName}>E-Set DMS</span>
          <span className={styles.brandSub}>Digital Management</span>
        </span>
      </div>
      <NavList />
      <div className={styles.footer}>
        <InstallButton variant="nav" />
      </div>
    </aside>
  );
}
