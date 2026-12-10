export const events = [
  { type: "DOCUMENT_REQUESTED", module: "workforce", category: "WORKFORCE", title: "HR asked you for a document", describe: (p) => p.documentTypeName ?? null, link: () => "/workforce/me?tab=Documents" },
  { type: "CONTRACT_FINALIZED", module: "workforce", category: "WORKFORCE", title: "A contract is ready to view", describe: (p) => p.contractNumber ?? null, link: () => "/workforce/me?tab=Contracts" },
  { type: "DOCUMENT_EXPIRING", module: "workforce", category: "WORKFORCE", title: "One of your documents expires soon",
    describe: (p) => (p.documentTypeName ? `${p.documentTypeName}${p.expiryDate ? `, ${p.expiryDate}` : ""}` : null), link: () => "/workforce/me?tab=Documents" },
];
