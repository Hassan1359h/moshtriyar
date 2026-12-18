import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SMSIR_API_KEY = process.env.SMSIR_API_KEY;

function json(res, status, body) { return res.status(status).set('Cache-Control', 'no-store').json(body); }

function statusFromDeliveryState(state) {
  return ({
    1: 'delivered',
    2: 'not_delivered',
    3: 'delivered_to_mta',
    4: 'not_delivered_to_mta',
    5: 'delivered_to_operator',
    6: 'failed',
    7: 'blacklisted',
    8: 'unknown'
  })[Number(state)] || null;
}

export default async function smsReports(req, res) {
  if (req.method !== 'GET') return json(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' });
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || !SUPABASE_URL || !SERVICE_ROLE_KEY) return json(res, 401, { success: false, error: 'UNAUTHORIZED' });
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await service.auth.getUser(token);
  if (authError || !authData?.user) return json(res, 401, { success: false, error: 'INVALID_SESSION' });
  const userId = authData.user.id;

  const { data: rows, error } = await service.from('sms_recipient_logs')
    .select('id, request_key, mobile, message_id, pack_id, status, delivery_state, delivery_at, error_message, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) return json(res, 500, { success: false, error: 'REPORT_QUERY_FAILED' });

  // Refresh provider delivery status for recent packs only. This is read-only against SMS.ir.
  if (SMSIR_API_KEY) {
    const packIds = [...new Set((rows || []).filter(r => r.pack_id && r.message_id && ['accepted','unknown','delivered_to_mta','delivered_to_operator'].includes(r.status)).map(r => r.pack_id))].slice(0, 10);
    for (const packId of packIds) {
      try {
        const response = await fetch(`https://api.sms.ir/v1/send/pack/${encodeURIComponent(packId)}`, {
          headers: { 'X-API-KEY': SMSIR_API_KEY, Accept: 'application/json' },
          signal: AbortSignal.timeout(12000)
        });
        if (!response.ok) continue;
        const result = await response.json();
        if (result?.status !== 1 || !Array.isArray(result.data)) continue;
        for (const providerRow of result.data) {
          const messageId = String(providerRow.messageId ?? '');
          const row = (rows || []).find(r => String(r.message_id ?? '') === messageId && r.pack_id === packId);
          if (!row) continue;
          const deliveryState = providerRow.deliveryState == null ? null : Number(providerRow.deliveryState);
          const mapped = statusFromDeliveryState(deliveryState);
          if (!mapped) continue;
          const deliveryAt = providerRow.deliveryDateTime ? new Date(Number(providerRow.deliveryDateTime) * 1000).toISOString() : null;
          await service.from('sms_recipient_logs').update({
            status: mapped,
            delivery_state: deliveryState,
            delivery_at: deliveryAt,
            updated_at: new Date().toISOString()
          }).eq('id', row.id).eq('user_id', userId);
          row.status = mapped;
          row.delivery_state = deliveryState;
          row.delivery_at = deliveryAt;
        }
      } catch (refreshError) {
        console.error('SMS report refresh failed:', refreshError?.message || refreshError);
      }
    }
  }
  return json(res, 200, { success: true, reports: rows || [] });
}
