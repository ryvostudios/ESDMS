import { z } from "zod";

// V2.1 Phase C: configurable option lists. The request only checks the code's
// shape; the database decides validity (foreign key: the option exists;
// trigger: it is active for new values), so administrators can add options
// without a code change. See migration 1787460000000.
export const optionCode = () => z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Choose an option from the list.");
