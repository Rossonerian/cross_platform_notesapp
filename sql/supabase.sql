-- Direct Supabase sync policies (run after sql/schema.sql)
-- Usage: apply sql/schema.sql first, then apply this file (pnpm --filter @pebble/edge-api migrate -- --supabase or Supabase SQL editor)
-- Known limit: two devices saving at the same moment can make a third miss an edit until that note changes again, whereas the own-server option does not have it

-- Newer Supabase projects do not open new tables to the app by themselves.
REVOKE ALL ON notes, note_updates, assets FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON notes, note_updates, assets TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE note_updates_seq_seq TO authenticated;

DROP POLICY IF EXISTS notes_owner ON notes;
CREATE POLICY notes_owner ON notes
  FOR ALL TO authenticated
  USING (user_id = auth.uid()::text)
  WITH CHECK (user_id = auth.uid()::text);

DROP POLICY IF EXISTS note_updates_owner ON note_updates;
CREATE POLICY note_updates_owner ON note_updates
  FOR ALL TO authenticated
  USING (user_id = auth.uid()::text)
  WITH CHECK (
    user_id = auth.uid()::text
    AND EXISTS (SELECT 1 FROM notes n WHERE n.id = note_id AND n.user_id = auth.uid()::text)
  );

DROP POLICY IF EXISTS assets_owner ON assets;
CREATE POLICY assets_owner ON assets
  FOR ALL TO authenticated
  USING (user_id = auth.uid()::text)
  WITH CHECK (
    user_id = auth.uid()::text
    AND EXISTS (SELECT 1 FROM notes n WHERE n.id = note_id AND n.user_id = auth.uid()::text)
  );
