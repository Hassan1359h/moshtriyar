
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL = 'https://nodejs-5d482da989.chbkn.dev';
const SUPABASE_ANON_KEY = 'sb_publishable_2UrLE2rdsB-GIrK6u_Pa0g_qeURaDDm';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
