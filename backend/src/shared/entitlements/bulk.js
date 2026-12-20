import { withTransaction } from "../db/with-transaction.js";

// V2.1 Phase D: bulk balance adjustment. Every row runs the same ledger
// logic as a single adjustment inside ONE transaction, each behind a
// savepoint so one refusal does not poison the rest. Preview always rolls
// back; apply commits only if every row succeeded (all or nothing).
const ROLLBACK = Symbol("rollback");

export async function runBulk(rows, applyRow, { apply }) {
  const results = [];
  let failed = false;
  try {
    await withTransaction(async (client) => {
      for (const [index, row] of rows.entries()) {
        await client.query("SAVEPOINT bulk_row");
        try {
          results.push({ index, ok: true, ...(await applyRow(client, row)) });
          await client.query("RELEASE SAVEPOINT bulk_row");
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT bulk_row");
          failed = true;
          results.push({ index, ok: false, error: error.expose === false ? "Could not be applied." : error.message });
        }
      }
      if (!apply || failed) throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
  return { applied: Boolean(apply && !failed), failed: results.filter((r) => !r.ok).length, results };
}
