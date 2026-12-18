import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

const html = (res, status, title, message) => res.status(status).set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:Tahoma,Arial,sans-serif;background:#f8fafc;padding:32px;line-height:2"><main style="max-width:520px;margin:40px auto;background:white;padding:28px;border-radius:16px"><h2>${title}</h2><p>${message}</p></main></body></html>`);

export default async function emailUnsubscribe(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return html(res, 405, 'درخواست نامعتبر', 'این درخواست پشتیبانی نمی‌شود.');
  const token = String(req.query?.token || req.body?.token || '');
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return html(res, 400, 'پیوند نامعتبر', 'پیوند لغو اشتراک معتبر نیست.');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return html(res, 503, 'خطای موقت', 'در حال حاضر امکان ثبت درخواست وجود ندارد.');
  const service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const { data: row, error } = await service.from('email_recipient_logs')
    .select('id,user_id,customer_id,status').eq('unsubscribe_token_hash', tokenHash).maybeSingle();
  if (error || !row) return html(res, 404, 'پیوند یافت نشد', 'این پیوند نامعتبر یا منقضی شده است.');
  if (row.customer_id) {
    await service.from('customers').update({ marketing_email_consent: false, email_opted_out_at: new Date().toISOString() })
      .eq('id', row.customer_id).eq('user_id', row.user_id);
  }
  await service.from('email_recipient_logs').update({ status: 'unsubscribed', unsubscribed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', row.id);
  return html(res, 200, 'لغو اشتراک انجام شد', 'درخواست شما ثبت شد و دیگر ایمیل تبلیغاتی از این کسب‌وکار دریافت نخواهید کرد.');
}
