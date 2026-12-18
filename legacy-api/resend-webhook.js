import { createClient } from '@supabase/supabase-js';
import { Webhook } from 'svix';

export default async function resendWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || !url || !key || !Buffer.isBuffer(req.rawBody)) return res.status(503).send('Webhook not configured');
  const headers = {
    'svix-id': req.headers['svix-id'],
    'svix-timestamp': req.headers['svix-timestamp'],
    'svix-signature': req.headers['svix-signature']
  };
  let event;
  try { event = new Webhook(secret).verify(req.rawBody, headers); }
  catch { return res.status(400).send('Invalid webhook signature'); }

  const eventType = String(event.type || '');
  const emailId = String(event.data?.email_id || event.data?.id || '');
  if (!emailId) return res.status(200).json({ received: true, ignored: true });
  const statusMap = {
    'email.delivered': 'delivered',
    'email.bounced': 'bounced',
    'email.complained': 'complained',
    'email.failed': 'failed',
    'email.delivery_delayed': 'delayed',
    'email.suppressed': 'suppressed'
  };
  const status = statusMap[eventType];
  if (!status) return res.status(200).json({ received: true, ignored: true });

  const service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await service.from('email_recipient_logs').update({
    status, updated_at: new Date().toISOString(),
    error_message: status === 'failed' || status === 'bounced' || status === 'complained' ? String(event.data?.reason || event.data?.bounce?.message || eventType).slice(0, 500) : null
  }).eq('resend_id', emailId);
  if (error) {
    console.error('Resend webhook update failed:', error.message);
    return res.status(500).send('Could not persist event');
  }
  return res.status(200).json({ received: true });
}
