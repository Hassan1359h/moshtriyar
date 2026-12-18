import { createClient } from '@supabase/supabase-js';
import { createHash, randomBytes } from 'node:crypto';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const SENDER_DOMAIN = 'moshtriyar.ir';
const MAX_RECIPIENTS = 500;
const BATCH_SIZE = 100;

const json = (res, status, body) => res.status(status).set('Cache-Control', 'no-store').json(body);
const cleanHeader = value => String(value ?? '').replace(/[\r\n<>]/g, ' ').replace(/[\x00-\x1F\x7F]/g, '').trim();
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
const hashToken = token => createHash('sha256').update(token).digest('hex');
const validUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));

async function getAuth(req, res) {
  const token = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || !SUPABASE_URL || !SERVICE_ROLE_KEY) { json(res, 401, { success: false, error: 'UNAUTHORIZED' }); return null; }
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await service.auth.getUser(token);
  if (error || !data?.user) { json(res, 401, { success: false, error: 'INVALID_SESSION' }); return null; }
  return { service, user: data.user };
}

async function domainVerified() {
  if (!RESEND_API_KEY) return false;
  const response = await fetch('https://api.resend.com/domains', {
    headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return (result.data || []).some(domain => domain.name === SENDER_DOMAIN && String(domain.status).toLowerCase() === 'verified');
}

async function saveSettings(service, userId, body, res) {
  const slug = String(body.senderSlug || '').trim().toLowerCase();
  const name = cleanHeader(body.senderName);
  if (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(slug) || name.length < 2 || name.length > 70) {
    return json(res, 400, { success: false, error: 'INVALID_SENDER_SETTINGS' });
  }
  const { data, error } = await service.from('business_email_settings').upsert({
    user_id: userId, sender_slug: slug, sender_name: name, updated_at: new Date().toISOString()
  }, { onConflict: 'user_id' }).select('sender_slug,sender_name').single();
  if (error) return json(res, error.code === '23505' ? 409 : 500, { success: false, error: error.code === '23505' ? 'SENDER_ADDRESS_ALREADY_USED' : 'SETTINGS_SAVE_FAILED' });
  return json(res, 200, { success: true, settings: data, senderAddress: `${data.sender_slug}@${SENDER_DOMAIN}` });
}

async function loadCustomersForUser(service, userId) {
  const all = [];
  const pageSize = 1000;
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await service.from('customers')
      .select('id,name,email,status,total_pending,marketing_email_consent,marketing_email_consent_at,email_opted_out_at')
      .eq('user_id', userId).order('created_at', { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < pageSize) return all;
  }
  throw new Error('CUSTOMER_LIMIT_EXCEEDED');
}

async function sendCampaign(service, userId, body, res) {
  if (!RESEND_API_KEY) return json(res, 503, { success: false, error: 'RESEND_API_NOT_CONFIGURED' });
  if (!validUuid(body.requestKey)) return json(res, 400, { success: false, error: 'INVALID_REQUEST_KEY' });
  const recipientType = body.recipientType;
  if (!['single','all','debtors'].includes(recipientType)) return json(res, 400, { success: false, error: 'INVALID_RECIPIENT_TYPE' });
  const subject = cleanHeader(body.subject);
  const plainText = String(body.message || '').trim();
  if (!subject || subject.length > 150 || !plainText || plainText.length > 10000 || /[\r\n]/.test(String(body.subject || ''))) return json(res, 400, { success: false, error: 'INVALID_EMAIL_CONTENT' });

  const { data: settings, error: settingsError } = await service.from('business_email_settings')
    .select('sender_slug,sender_name').eq('user_id', userId).maybeSingle();
  if (settingsError || !settings) return json(res, 400, { success: false, error: 'SENDER_SETTINGS_REQUIRED' });
  let verified = false;
  try { verified = await domainVerified(); } catch {}
  if (!verified) return json(res, 503, { success: false, error: 'SENDER_DOMAIN_NOT_VERIFIED' });

  let allCustomers;
  try { allCustomers = await loadCustomersForUser(service, userId); }
  catch (customerError) { return json(res, 500, { success: false, error: customerError.message === 'CUSTOMER_LIMIT_EXCEEDED' ? 'CUSTOMER_LIMIT_EXCEEDED' : 'CUSTOMER_QUERY_FAILED' }); }

  const requestedIds = Array.isArray(body.customerIds) ? [...new Set(body.customerIds.map(String))] : [];
  if (recipientType === 'single' && (requestedIds.length !== 1 || requestedIds.some(id => !validUuid(id)))) {
    return json(res, 400, { success: false, error: 'INVALID_CUSTOMER_SELECTION' });
  }
  let targets = (allCustomers || []).filter(customer => {
    if (recipientType === 'single' && !requestedIds.includes(customer.id)) return false;
    if (recipientType === 'debtors' && customer.status !== 'debtor' && !(Number(customer.total_pending) > 0)) return false;
    return true;
  });
  targets = targets.filter(customer => customer.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)
    && customer.marketing_email_consent === true && !!customer.marketing_email_consent_at && !customer.email_opted_out_at);
  const unique = new Map();
  for (const customer of targets) unique.set(customer.email.toLowerCase(), customer);
  targets = [...unique.values()];
  if (!targets.length) return json(res, 400, { success: false, error: 'NO_CONSENTED_EMAIL_RECIPIENTS' });
  if (targets.length > MAX_RECIPIENTS) return json(res, 400, { success: false, error: 'RECIPIENT_LIMIT_EXCEEDED', maxRecipients: MAX_RECIPIENTS });

  const safeSenderName = cleanHeader(settings.sender_name);
  if (safeSenderName.length < 2 || safeSenderName.length > 70) return json(res, 400, { success: false, error: 'INVALID_SENDER_SETTINGS' });
  const senderAddress = `${settings.sender_slug}@${SENDER_DOMAIN}`;
  const { data: campaign, error: campaignError } = await service.from('email_campaigns').insert({
    user_id: userId, request_key: body.requestKey, sender_address: senderAddress,
    sender_name: safeSenderName, recipient_type: recipientType,
    subject, recipient_count: targets.length, status: 'pending'
  }).select('id').single();
  if (campaignError) return json(res, campaignError.code === '23505' ? 409 : 500, { success: false, error: campaignError.code === '23505' ? 'DUPLICATE_CAMPAIGN_REQUEST' : 'CAMPAIGN_CREATE_FAILED' });

  const unsubscribeBase = 'https://moshtriyar.ir/api/email-unsubscribe?token=';
  const prepared = targets.map(customer => {
    const token = randomBytes(32).toString('base64url');
    return {
      customer,
      token,
      log: {
        campaign_id: campaign.id, user_id: userId, customer_id: customer.id,
        email: customer.email, unsubscribe_token_hash: hashToken(token), status: 'pending'
      }
    };
  });
  const { data: logRows, error: logError } = await service.from('email_recipient_logs')
    .insert(prepared.map(item => item.log)).select('id,email');
  if (logError || !logRows || logRows.length !== prepared.length) {
    await service.from('email_campaigns').update({ status: 'failed', error_message: 'RECIPIENT_LOG_CREATE_FAILED' }).eq('id', campaign.id);
    return json(res, 500, { success: false, error: 'RECIPIENT_LOG_CREATE_FAILED' });
  }
  const byEmail = new Map(logRows.map(row => [row.email.toLowerCase(), row.id]));
  const items = prepared.map(item => ({ ...item, logId: byEmail.get(item.customer.email.toLowerCase()) }));
  const htmlBody = escapeHtml(plainText).replace(/\r?\n/g, '<br>');
  let accepted = 0;
  let failed = 0;
  let unknown = false;
  const providerResponses = [];

  for (let offset = 0; offset < items.length; offset += BATCH_SIZE) {
    const batch = items.slice(offset, offset + BATCH_SIZE);
    const emails = batch.map(item => {
      const unsubscribeUrl = unsubscribeBase + encodeURIComponent(item.token);
      return {
        from: `${safeSenderName} <${senderAddress}>`,
        to: [item.customer.email],
        subject,
        html: `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:2;white-space:normal">${htmlBody}</div><hr><p dir="rtl" style="font-size:12px;color:#64748b">برای لغو دریافت ایمیل‌های تبلیغاتی <a href="${unsubscribeUrl}">اینجا کلیک کنید</a>.</p>`,
        headers: {
          'List-Unsubscribe': `<${unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
        }
      };
    });
    let response;
    let result;
    try {
      response = await fetch('https://api.resend.com/emails/batch', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `${campaign.id}-${Math.floor(offset / BATCH_SIZE)}`
        },
        body: JSON.stringify(emails),
        signal: AbortSignal.timeout(25000)
      });
      result = await response.json().catch(() => ({}));
    } catch (error) {
      unknown = true;
      const ids = items.slice(offset).map(item => item.logId);
      await service.from('email_recipient_logs').update({ status: 'unknown', error_message: 'PROVIDER_OUTCOME_UNKNOWN' }).in('id', ids);
      break;
    }
    const resultRows = Array.isArray(result.data) ? result.data : [];
    if (!response.ok || !resultRows.length) {
      const isAmbiguous = response.status >= 500 || (response.ok && !resultRows.length);
      unknown = isAmbiguous;
      failed += isAmbiguous ? 0 : batch.length;
      const affected = items.slice(offset);
      await service.from('email_recipient_logs').update({
        status: isAmbiguous ? 'unknown' : 'failed',
        error_message: String(result.message || result.error?.message || `RESEND_HTTP_${response.status}`).slice(0, 500)
      }).in('id', affected.map(item => item.logId));
      if (isAmbiguous) break;
      failed += items.length - offset - batch.length;
      providerResponses.push({ offset, error: result.message || result.error || response.status });
      break;
    }
    const ids = resultRows.map(row => row?.id || null);
    for (let index = 0; index < batch.length; index++) {
      const resendId = ids[index];
      if (resendId) {
        accepted++;
        await service.from('email_recipient_logs').update({ status: 'accepted', resend_id: String(resendId) }).eq('id', batch[index].logId);
      } else {
        failed++;
        await service.from('email_recipient_logs').update({ status: 'failed', error_message: 'RESEND_NO_MESSAGE_ID' }).eq('id', batch[index].logId);
      }
    }
    providerResponses.push({ offset, count: batch.length, accepted: ids.filter(Boolean).length });
  }

  const status = unknown ? 'unknown' : accepted === targets.length ? 'sent' : accepted ? 'partial' : 'failed';
  await service.from('email_campaigns').update({
    accepted_count: accepted, failed_count: failed, status,
    provider_response: { batches: providerResponses },
    error_message: unknown ? 'PROVIDER_OUTCOME_UNKNOWN' : null,
    updated_at: new Date().toISOString()
  }).eq('id', campaign.id).eq('user_id', userId);
  return json(res, 200, { success: true, campaignId: campaign.id, status, recipients: targets.length, accepted, failed, unknown });
}

export default async function emailCenter(req, res) {
  const auth = await getAuth(req, res);
  if (!auth) return;
  const { service, user } = auth;
  if (req.method === 'GET') {
    const [{ data: settings }, { data: campaigns }, { data: recipients }] = await Promise.all([
      service.from('business_email_settings').select('sender_slug,sender_name').eq('user_id', user.id).maybeSingle(),
      service.from('email_campaigns').select('id,subject,recipient_type,recipient_count,accepted_count,failed_count,status,created_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(20),
      service.from('email_recipient_logs').select('id,email,status,error_message,created_at,unsubscribed_at').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100)
    ]);
    return json(res, 200, { success: true, settings: settings || null, senderAddress: settings ? `${settings.sender_slug}@${SENDER_DOMAIN}` : null, campaigns: campaigns || [], recipients: recipients || [] });
  }
  if (req.method !== 'POST') return json(res, 405, { success: false, error: 'METHOD_NOT_ALLOWED' });
  const body = req.body || {};
  if (body.action === 'save-settings') return saveSettings(service, user.id, body, res);
  if (body.action === 'send') return sendCampaign(service, user.id, body, res);
  return json(res, 400, { success: false, error: 'INVALID_ACTION' });
}
