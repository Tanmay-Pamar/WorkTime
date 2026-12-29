// WorkTime — Supabase connection settings.
//
// Find these in your Supabase dashboard: Project Settings → API (or "Connect").
//   SUPABASE_URL       → the "Project URL", e.g. https://abcdefgh.supabase.co
//   SUPABASE_ANON_KEY  → the "anon" / "publishable" public key
//
// The anon key is designed to be public and safe to ship in browser code: your data is
// protected by the Row Level Security rules created by supabase/schema.sql.
// NEVER put the "service_role" / secret key here.
window.WORKTIME_CONFIG = {
  SUPABASE_URL: "YOUR_SUPABASE_URL",
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",
};
