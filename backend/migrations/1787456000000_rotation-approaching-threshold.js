export async function up(pgm) {
  pgm.sql(`ALTER TABLE rotation_policies
    ADD COLUMN approaching_percent integer NOT NULL DEFAULT 25 CHECK (approaching_percent BETWEEN 1 AND 100),
    ADD COLUMN settings_revision integer NOT NULL DEFAULT 1 CHECK (settings_revision > 0);`);
}
export async function down() {
  throw new Error("Rotation presentation settings are forward-only; preserve configuration history.");
}
