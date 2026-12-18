import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SMSIR_API_KEY = process.env.SMSIR_API_KEY;
const SMSIR_BASE_URL = 'https://api.sms.ir';
const MAX_RECIPIENTS = 500;
const MAX_BATCH = 100;
const REQUEST_TIMEOUT_MS = 25000;

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
);
const GSM_EXT = new Set(['^', '{', '}', '\\', '[', '~', ']', '|', '€', '\f']);

function json(res, status, body) {
  return res.status(status).set('Cache-Control', 'no-store').json(body);
}

function normalizeMobile(value) {
  const fa = '۰۱۲۳۴۵۶۷۸۹';
  const ar = '٠١٢٣٤٥٦٧٨٩';
  let s = String(value ?? '').trim();
  s = [...s].map(ch => fa.includes(ch) ? String(fa.indexOf(ch)) : ar.includes(ch) ? String(ar.indexOf(ch)) : ch).join('');
  s = s.replace(/[\s()+-]/g, '');
  if (s.startsWith('0098')) s = '0' + s.slice(4);
  else if (s.startsWith('98')) s = '0' + s.slice(2);
  else if (s.length === 10 && s.startsWith('9')) s = '0' + s;
  return /^09\d{9}$/.test(s) ? s : null;
}

function smsParts(message) {
  let gsmUnits = 0;
  let gsm = true;
  for (const ch of message) {
    if (GSM_BASIC.has(ch)) gsmUnits += 1;
    else if (GSM_EXT.has(ch)) gsmUnits += 2;
    else { gsm = false; break; }
  }
  if (gsm) return gsmUnits <= 160 ? 1 : Math.ceil(gsmUnits / 153);
  const units = message.length; // UTF-16 code units; matches UCS-2 SMS accounting for surrogate pairs.
  return units <= 70 ? 1 : Math.ceil(units / 67);
}

function safeError(error) {
  return String(error?.message || error || 'Unknown error').slice(0, 500);
}

function getClients(token) {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error('Server database configuration is incomplete');
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const userClient = createClient(SUPABASE_URL, process.env.SUPABASE_ANON_KEY || SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  return { service, userClient };
}

async function authenticate(req, res) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) { json(res, 401, { success: false, error: 'UNAUTHORIZED' }); return null; }
  let clients;
  try { clients = getClients(match[1]); }
  catch (error) { json(res, 503, { success: false, error: safeError(error) }); return null; }
  const { data, error } = await clients.service.auth.getUser(match[1]);
  if (error || !data?.user) { json(res, 401, { success: false, error: 'INVALID_SESSION' }); return null; }
  return { ...clients, user: data.user };
}

async function updateRequest(service, userId, requestKey, status, billedUnits, extra = {}) {
  const { data, error } = await service.rpc('finalize_sms_quota', {
    p_user_id: userId,
    p_request_key: requestKey,
    p_final_status: status,
    p_billable_units: billedUnits,
    p_pack_id: extra.packId || null,
    p_provider_cost: Number.isFinite(Number(extra.cost)) ? Number(extra.cost) : null,
    p_provider_response: extra.response || null,
    p_error_message: extra.error || null
  });
  if (error) throw error;
  return data;
}

async function insertRecipientRows(service, rows) {
  if (!rows.length) return;
  const { error } = await service.from('sms_recipient_logs').insert(rows);
  if (error) throw error;
}

async function insertCampaignLog(service, userId, requestKey, lineNumber, recipientType, message, recipientCount, status, billedUnits, packs) {
  const providerResponse = { packs };
  const { error } = await service.from('sms_logs').insert({
    user_id: userId, line_number: lineNumber, recipient_type: recipientType,
    recipient_count: recipientCount, message_text: message, status,
    request_key: requestKey, sms_units: billedUnits,
    pack_id: packs.length === 1 ? packs[0].packId : null,
    provider_cost: packs.reduce((sum, p) => sum + (Number(p.cost) || 0), 0),
    provider_response: providerResponse
  });
  if (error) console.error('sms_logs insert failed:', error.message);
}

async function loadCustomersForUser(service, userId) {
  const all = [];
  const pageSize = 1000;
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await service.from('customers')
      .select('id, phone, marketing_sms_consent, marketing_sms_consent_at, sms_opted_out_at')
      .eq('user_id', userId).order('created_at', { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < pageSize) return all;
  }
  throw new Error('CUSTOMER_LIMIT_EXCEEDED');
}

async function sendSms(req, res) {
  if (req.method !== 'POST') return json(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' });
  const auth = await authenticate(req, res);
  if (!auth) return;
  const { service, user } = auth;
  const { mobiles: rawMobiles, message: rawMessage, lineNumber: rawLine, recipientType = 'single', requestKey } = req.body || {};

  const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  const lineNumber = String(rawLine ?? '').trim();
  if (!message || message.length > 2000) return json(res, 400, { success: false, error: 'INVALID_MESSAGE' });
  if (!/^\d{5,20}$/.test(lineNumber)) return json(res, 400, { success: false, error: 'INVALID_SENDER_LINE' });
  if (!Array.isArray(rawMobiles) || rawMobiles.length < 1 || rawMobiles.length > MAX_RECIPIENTS) {
    return json(res, 400, { success: false, error: 'INVALID_RECIPIENT_COUNT', maxRecipients: MAX_RECIPIENTS });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(requestKey || ''))) {
    return json(res, 400, { success: false, error: 'INVALID_REQUEST_KEY' });
  }
  if (!['single', 'all', 'debtors'].includes(recipientType)) return json(res, 400, { success: false, error: 'INVALID_RECIPIENT_TYPE' });

  const mobiles = [...new Set(rawMobiles.map(normalizeMobile))];
  if (mobiles.some(m => !m) || mobiles.length !== rawMobiles.length) {
    return json(res, 400, { success: false, error: 'INVALID_OR_DUPLICATE_MOBILE' });
  }

  // Server-side ownership and consent verification. Client-side checkboxes are never trusted.
  let customers;
  try { customers = await loadCustomersForUser(service, user.id); }
  catch (customerError) { return json(res, 500, { success: false, error: customerError.message === 'CUSTOMER_LIMIT_EXCEEDED' ? 'CUSTOMER_LIMIT_EXCEEDED' : 'CUSTOMER_VALIDATION_FAILED' }); }
  const eligible = new Set((customers || [])
    .filter(c => c.marketing_sms_consent === true && !!c.marketing_sms_consent_at && !c.sms_opted_out_at)
    .map(c => normalizeMobile(c.phone)).filter(Boolean));
  if (mobiles.some(m => !eligible.has(m))) return json(res, 403, { success: false, error: 'RECIPIENT_NOT_CONSENTED_OR_NOT_OWNED' });

  const partsPerRecipient = smsParts(message);
  const requestedUnits = mobiles.length * partsPerRecipient;
  // Safe by default: validation-only mode never reserves quota or contacts SMS.ir.
  if (process.env.SMSIR_DRY_RUN !== 'false') {
    return json(res, 200, { success: true, dryRun: true, sent: 0, recipients: mobiles.length, partsPerRecipient, estimatedUnits: requestedUnits, message: 'اعتبارسنجی انجام شد؛ هیچ پیامکی ارسال و هیچ سهمیه‌ای مصرف نشد.' });
  }
  const reservation = await service.rpc('reserve_sms_quota', {
    p_user_id: user.id,
    p_request_key: requestKey,
    p_sms_units: requestedUnits
  });
  if (reservation.error) return json(res, 500, { success: false, error: 'QUOTA_RESERVATION_FAILED' });
  const reservationData = reservation.data || {};
  if (!reservationData.success) {
    const status = reservationData.error === 'INSUFFICIENT_QUOTA' ? 402 : 409;
    return json(res, status, { success: false, ...reservationData });
  }

  if (!SMSIR_API_KEY) {
    await updateRequest(service, user.id, requestKey, 'failed', 0, { error: 'SMSIR_API_KEY_NOT_CONFIGURED' });
    return json(res, 503, { success: false, error: 'SMS_PROVIDER_NOT_CONFIGURED' });
  }

  const acceptedRows = [];
  const packs = [];
  let billedUnits = 0;
  let anyUnknown = false;
  try {
    for (let offset = 0; offset < mobiles.length; offset += MAX_BATCH) {
      const batch = mobiles.slice(offset, offset + MAX_BATCH);
      // The line number is serialized as a raw JSON integer to preserve its 64-bit value.
      const payload = JSON.stringify({ lineNumber: '__LINE_NUMBER__', messageText: message, mobiles: batch, sendDateTime: null })
        .replace('"__LINE_NUMBER__"', lineNumber);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let response;
      let result;
      try {
        response = await fetch(`${SMSIR_BASE_URL}/v1/send/bulk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-API-KEY': SMSIR_API_KEY },
          body: payload,
          signal: controller.signal
        });
        result = await response.json();
      } catch (error) {
        anyUnknown = true;
        throw new Error(`PROVIDER_OUTCOME_UNKNOWN: ${safeError(error)}`);
      } finally { clearTimeout(timeout); }

      if (!response.ok || result?.status !== 1 || !result?.data) {
        const providerMessage = safeError(result?.message || `SMSIR_HTTP_${response.status}`);
        const finalStatus = packs.length ? 'partial' : 'failed';
        const packResponse = { packs, failedBatchOffset: offset, provider: result || null };
        await updateRequest(service, user.id, requestKey, finalStatus, billedUnits, { response: packResponse, error: providerMessage });
        await insertRecipientRows(service, batch.map(mobile => ({ user_id: user.id, request_key: requestKey, mobile, status: 'failed', error_message: providerMessage })));
        await insertCampaignLog(service, user.id, requestKey, lineNumber, recipientType, message, mobiles.length, finalStatus, billedUnits, packs);
        return json(res, 502, { success: false, status: finalStatus, sent: acceptedRows.length, failed: batch.length, error: 'SMS_PROVIDER_REJECTED' });
      }

      const data = result.data;
      const messageIds = Array.isArray(data.messageIds) ? data.messageIds : [];
      const packId = data.packId || null;
      packs.push({ packId, cost: data.cost ?? null, messageIds });
      const rows = batch.map((mobile, index) => {
        const hasResult = index < messageIds.length;
        const rawId = hasResult ? messageIds[index] : undefined;
        const id = rawId == null ? null : String(rawId);
        if (id && id !== '0') {
          acceptedRows.push(mobile);
          billedUnits += partsPerRecipient;
          return { user_id: user.id, request_key: requestKey, mobile, message_id: id, pack_id: packId, status: 'accepted' };
        }
        const status = !hasResult ? 'unknown' : id === '0' ? 'blacklisted' : 'invalid';
        return { user_id: user.id, request_key: requestKey, mobile, message_id: null, pack_id: packId, status };
      });
      await insertRecipientRows(service, rows);
      if (messageIds.length !== batch.length) anyUnknown = true;
    }

    const finalStatus = anyUnknown ? 'unknown' : acceptedRows.length === mobiles.length ? 'sent' : acceptedRows.length ? 'partial' : 'failed';
    // Unknown outcomes keep the full reservation by design; otherwise only provider-accepted messages are billed.
    const finalBillable = anyUnknown ? requestedUnits : billedUnits;
    const providerResponse = { packs };
    await updateRequest(service, user.id, requestKey, finalStatus, finalBillable, {
      packId: packs.length === 1 ? packs[0].packId : null,
      cost: packs.reduce((sum, p) => sum + (Number(p.cost) || 0), 0),
      response: providerResponse,
      error: anyUnknown ? 'PROVIDER_RESULT_INCOMPLETE' : null
    });
    await insertCampaignLog(service, user.id, requestKey, lineNumber, recipientType, message, mobiles.length, finalStatus, finalBillable, packs);
    return json(res, 200, { success: true, status: finalStatus, sent: acceptedRows.length, rejected: mobiles.length - acceptedRows.length, recipients: mobiles.length, partsPerRecipient, billedUnits: finalBillable, packIds: packs.map(p => p.packId).filter(Boolean) });
  } catch (error) {
    const messageText = safeError(error);
    const finalStatus = anyUnknown || packs.length > 0 || messageText.includes('PROVIDER_OUTCOME_UNKNOWN') ? 'unknown' : 'failed';
    try {
      await updateRequest(service, user.id, requestKey, finalStatus, finalStatus === 'unknown' ? requestedUnits : billedUnits, {
        response: { packs }, error: messageText
      });
    } catch (finalizeError) { console.error('SMS quota finalization failed:', safeError(finalizeError)); }
    try {
      const already = new Set(acceptedRows);
      await insertRecipientRows(service, mobiles.filter(m => !already.has(m)).map(mobile => ({
        user_id: user.id, request_key: requestKey, mobile,
        status: finalStatus === 'unknown' ? 'unknown' : 'failed', error_message: messageText
      })));
      await insertCampaignLog(service, user.id, requestKey, lineNumber, recipientType, message, mobiles.length, finalStatus, finalStatus === 'unknown' ? requestedUnits : billedUnits, packs);
    } catch (logError) { console.error('SMS recipient logging failed:', safeError(logError)); }
    return json(res, 502, { success: false, status: finalStatus, sent: acceptedRows.length, error: finalStatus === 'unknown' ? 'PROVIDER_OUTCOME_UNKNOWN_DO_NOT_RETRY' : 'SMS_SEND_FAILED' });
  }
}

export default sendSms;
