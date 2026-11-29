
const SUPABASE_URL = "https://uhqkiwgkcaijiqusudmr.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_ZhBwvqp9k4Q3pUOSNhmvhg_bNBwPiB-";

window.chessSupabase = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY
);
