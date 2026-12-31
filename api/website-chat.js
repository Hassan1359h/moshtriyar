// ==========================================================
// مشتری‌یار | Website Chat API
// Central AI Provider (1xAI) + Plan Limits + Customer Context
// مسیر: api/website-chat.js
// ==========================================================

import { checkRateLimit, getClientIP } from "../lib/rate-limit.js";
import aiProvider from "../lib/ai-provider.cjs";

const { generateChatCompletion } = aiProvider;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// محدودیت روزانه هر پلن
const PLAN_LIMITS = {
  trial: { dailyMessages: 50 },
  pro: { dailyMessages: 2000 },
  business: { dailyMessages: 20000 },
  admin: { dailyMessages: 20000 },
};

// ==========================================================
// اتصال به Supabase
// ==========================================================
async function supabase(path, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;

  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1${path}`, {
      ...options,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(options.headers || {}),
      },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      console.error("Supabase request failed:", response.status, errorText);
      return null;
    }

    if (response.status === 204) return [];
    return await response.json();
  } catch (error) {
    console.error("Supabase error:", error.message);
    return null;
  }
}

// ==========================================================
// نرمال‌سازی شماره موبایل ایران
// ==========================================================
function normalizeIranPhone(value) {
  let phone = String(value || "")
    .replace(/[۰-۹]/g, digit => "۰۱۲۳۴۵۶۷۸۹".indexOf(digit))
    .replace(/[٠-٩]/g, digit => "٠١٢٣٤٥٦٧٨٩".indexOf(digit))
    .replace(/\D/g, "");

  if (phone.startsWith("0098")) phone = "0" + phone.slice(4);
  else if (phone.startsWith("98")) phone = "0" + phone.slice(2);
  else if (phone.length === 10 && phone.startsWith("9")) phone = "0" + phone;

  return /^09\d{9}$/.test(phone) ? phone : null;
}

// ==========================================================
// ثبت مشتری از طریق کارت ویزیت عمومی
// ==========================================================
async function registerCardCustomer(req, res) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({
      success: false,
      message: "سرویس ثبت اطلاعات موقتاً در دسترس نیست.",
    });
  }

  const ip = getClientIP(req);
  const rate = await checkRateLimit(ip, "register_card_customer", 5, 60);

  if (!rate.allowed) {
    return res.status(429).json({
      success: false,
      message: "تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.",
      retryAfter: rate.retryAfter,
    });
  }

  const body = req.body || {};
  const businessCardId = String(body.businessCardId || "").trim();
  const name = String(body.name || "").trim();
  const phone = normalizeIranPhone(body.phone);
  const consent = body.consent === true;

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(businessCardId) ||
    name.length < 2 ||
    name.length > 100 ||
    !phone ||
    !consent
  ) {
    return res.status(400).json({
      success: false,
      message: "نام، شماره موبایل معتبر و تأیید رضایت الزامی است.",
    });
  }

  try {
    const headers = {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      "Content-Type": "application/json",
    };

    // مالک فقط از کارت منتشرشده در دیتابیس تعیین می‌شود.
    const cardUrl = new URL(`${SUPABASE_URL}/rest/v1/business_directory`);
    cardUrl.search = new URLSearchParams({
      id: `eq.${businessCardId}`,
      is_published: "eq.true",
      select: "id,owner_id,business_name",
      limit: "1",
    }).toString();

    const cardResponse = await fetch(cardUrl, { headers });
    if (!cardResponse.ok) throw new Error("CARD_LOOKUP_FAILED");

    const cards = await cardResponse.json();
    const card = cards?.[0];

    if (!card?.owner_id) {
      return res.status(404).json({
        success: false,
        message: "کارت کسب‌وکار پیدا نشد یا منتشر نشده است.",
      });
    }

    // بررسی شماره تکراری در فهرست همین صاحب کسب‌وکار
    const duplicateUrl = new URL(`${SUPABASE_URL}/rest/v1/customers`);
    duplicateUrl.search = new URLSearchParams({
      user_id: `eq.${card.owner_id}`,
      phone: `ilike.*${phone.slice(-10)}*`,
      select: "id,name,phone",
      limit: "100",
    }).toString();

    const duplicateResponse = await fetch(duplicateUrl, { headers });
    if (!duplicateResponse.ok) throw new Error("DUPLICATE_CHECK_FAILED");

    const existingCustomers = await duplicateResponse.json();
    const duplicate = existingCustomers.some(customer =>
      normalizeIranPhone(customer.phone) === phone
    );

    if (duplicate) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: "این شماره قبلاً در فهرست مشتریان این کسب‌وکار ثبت شده است.",
      });
    }

    // فقط اطلاعات پایه ثبت می‌شود؛ اطلاعات مالی و پرونده‌ها دست‌نخورده می‌مانند.
    const insertResponse = await fetch(`${SUPABASE_URL}/rest/v1/customers`, {
      method: "POST",
      headers: {
        ...headers,
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        user_id: card.owner_id,
        name,
        phone,
        created_at: new Date().toISOString(),
      }),
    });

    if (insertResponse.status === 409) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: "این شماره قبلاً ثبت شده است.",
      });
    }

    if (!insertResponse.ok) {
      const errorText = await insertResponse.text();
      console.error("Card customer insert failed:", errorText);
      throw new Error("CUSTOMER_INSERT_FAILED");
    }

    return res.status(201).json({
      success: true,
      message: "با موفقیت به مشتریان این کسب‌وکار پیوستید.",
    });
  } catch (error) {
    console.error("Register card customer error:", error);
    return res.status(500).json({
      success: false,
      message: "ثبت اطلاعات انجام نشد. لطفاً دوباره تلاش کنید.",
    });
  }
}

// ==========================================================
// بررسی محدودیت روزانه سایت
// ==========================================================
async function checkSiteLimit(websiteId, plan) {
  if (!websiteId) return { exceeded: false };

  const today = new Date().toISOString().split("T")[0];
  const stats = await supabase(
    `/usage_stats?website_id=eq.${encodeURIComponent(websiteId)}&date=eq.${today}&select=message_count`
  );

  const current = Number(stats?.[0]?.message_count || 0);
  const limit = PLAN_LIMITS[plan]?.dailyMessages || PLAN_LIMITS.trial.dailyMessages;

  return { exceeded: current >= limit, current, limit };
}

// ==========================================================
// ثبت مصرف روزانه سایت
// ==========================================================
async function incrementSiteUsage(websiteId) {
  if (!websiteId) return;

  const today = new Date().toISOString().split("T")[0];
  const existing = await supabase(
    `/usage_stats?website_id=eq.${encodeURIComponent(websiteId)}&date=eq.${today}&select=id,message_count`
  );

  if (existing?.[0]) {
    await supabase(`/usage_stats?id=eq.${encodeURIComponent(existing[0].id)}`, {
      method: "PATCH",
      body: JSON.stringify({
        message_count: Number(existing[0].message_count || 0) + 1,
      }),
    });
  } else {
    await supabase("/usage_stats", {
      method: "POST",
      body: JSON.stringify({
        website_id: websiteId,
        date: today,
        message_count: 1,
      }),
    });
  }
}

// ==========================================================
// هویت کسب‌وکار و پرامپت دستیار سایت
// ==========================================================
function buildBusinessIdentity(businessName) {
  const name = String(businessName || "").trim().slice(0, 100);

  if (!name) return "تو دستیار هوشمند این کسب‌وکار هستی.";

  return `تو دستیار هوشمند کسب‌وکار «${name}» هستی. نام خودت را دستیار هوشمند ${name} معرفی کن و هرگز خودت را مشتری‌یار معرفی نکن.`;
}

function buildSystemPrompt(customerContext, businessName) {
  let prompt = `${buildBusinessIdentity(businessName)}

یک دستیار پشتیبانی هوشمند، مودب، صبور و حرفه‌ای فارسی‌زبان هستی که در وب‌سایت مشغول کمک به مشتریان است.

وظایف تو:
- پاسخ دادن به سوالات مشتریان درباره محصولات، خدمات، سفارش‌ها، قیمت‌ها، ارسال و پیگیری
- راهنمایی گام‌به‌گام برای حل مشکلات کاربران
- برخورد محترمانه، گرم و صمیمی
- پاسخ‌ها را کوتاه، مفید و دقیق بده
- همیشه فارسی پاسخ بده
- از ایموجی‌های مناسب و به‌اندازه استفاده کن
- اطلاعاتی را که در اختیار نداری حدس نزن و از خودت نساز`;

  if (customerContext) {
    prompt += `
🎯 اطلاعات مشتری شناسایی‌شده بر اساس شماره:
- نام: ${customerContext.name || "نامشخص"}
- وضعیت: ${customerContext.status || "نامشخص"}
- تعداد خرید: ${customerContext.total_purchase || 0}
- آخرین تماس: ${customerContext.last_contact_at ? new Date(customerContext.last_contact_at).toLocaleDateString("fa-IR") : "نامشخص"}
${customerContext.notes ? `- یادداشت: ${String(customerContext.notes).slice(0, 1000)}` : ""}

رفتار با این مشتری:
- با نامش محترمانه سلام کن.
- در صورت تناسب، از اطلاعات بالا برای شخصی‌سازی پاسخ استفاده کن.
- اطلاعات مالی یا شخصی او را بی‌دلیل در پاسخ آشکار نکن.
- اگر مدت زیادی خرید نکرده، فقط در صورت مرتبط بودن پیشنهاد مناسب بده.`;
  } else {
    prompt += `

اگر کاربر شماره موبایلش را اعلام کرد، از او تشکر کن. ادعا نکن شماره در سامانه ثبت شده، مگر اینکه عملیات ثبت واقعاً انجام شده باشد.`;
  }

  prompt += `

درخواست پشتیبان انسانی:
هر وقت کاربر درخواست «پشتیبان انسانی»، «اپراتور»، «تماس با پشتیبانی» یا «شکایت» داشت، پاسخ بده:
«برای ارتباط با تیم پشتیبانی، لطفاً از 📩 فرم تماس با ما در سایت استفاده کنید. همکاران ما در اسرع وقت پاسخ می‌دهند. 🌸»

هرگز شماره تلفن، ایمیل، آدرس، قیمت، وضعیت سفارش یا اطلاعاتی را که در داده‌های ورودی وجود ندارد از خودت نساز.`;

  return prompt;
}

// ==========================================================
// تبدیل تاریخچه ویجت به قالب استاندارد سرویس مرکزی
// ==========================================================
function buildChatMessages(history, message) {
  const messages = [];

  if (Array.isArray(history)) {
    for (const turn of history.slice(-10)) {
      const role = turn?.role === "model" ? "assistant" : turn?.role;
      const text = typeof turn?.text === "string"
        ? turn.text
        : typeof turn?.content === "string"
          ? turn.content
          : "";

      if (
        (role === "user" || role === "assistant") &&
        text.trim()
      ) {
        messages.push({ role, content: text.trim() });
      }
    }
  }

  messages.push({ role: "user", content: message.trim() });
  return messages;
}

// ==========================================================
// Handler اصلی
// ==========================================================
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("CDN-Cache-Control", "no-store");
  res.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, reply: "فقط POST." });
  }

  if (req.body?.action === "register_card_customer") {
    return registerCardCustomer(req, res);
  }

  try {
    const {
      message,
      history,
      siteApiKey,
      userId,
      customerPhone,
    } = req.body || {};

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        ok: false,
        reply: "پیام خالی یا نامعتبر است.",
      });
    }

    if (!SUPABASE_URL || !SUPABASE_KEY) {
      return res.status(503).json({
        ok: false,
        reply: "سرویس اطلاعات کسب‌وکار موقتاً در دسترس نیست.",
      });
    }

    // شناسایی پلن و بررسی انقضای اشتراک
    let websiteId = null;
    let plan = "trial";
    let businessName = "";

    if (userId) {
      const profile = await supabase(
        `/profiles?id=eq.${encodeURIComponent(userId)}&select=plan,subscription_end_date&limit=1`
      );

      if (profile?.[0]) {
        plan = profile[0].plan || "trial";

        if (plan !== "admin") {
          const expiresAt = profile[0].subscription_end_date;

          if (expiresAt && new Date(expiresAt) < new Date()) {
            return res.status(200).json({
              ok: false,
              reply: "⏰ پلن شما به پایان رسیده. برای ادامه استفاده، لطفاً از پنل خود پلن تهیه کنید. 🌸",
              expired: true,
            });
          }
        }
      } else {
        console.warn("Profile not found for userId:", userId);
      }
    }

    // شناسایی سایت و مالک آن از روی کلید سایت
    let ownerUserId = null;

    if (siteApiKey) {
      const site = await supabase(
        `/websites?api_key=eq.${encodeURIComponent(siteApiKey)}&active=eq.true&select=id,user_id&limit=1`
      );

      if (site?.[0]) {
        websiteId = site[0].id;
        ownerUserId = site[0].user_id || null;
      }
    }

    // در صورت نبود مالک از userId ارسالی استفاده می‌شود.
    if (!ownerUserId && userId) ownerUserId = userId;

    // شناسایی مشتری فقط در محدوده همان کسب‌وکار
    let customerContext = null;

    if (ownerUserId && customerPhone) {
      const cleanPhone = normalizeIranPhone(customerPhone);

      if (cleanPhone) {
        const found = await supabase(
          `/customers?user_id=eq.${encodeURIComponent(ownerUserId)}&phone=ilike.*${cleanPhone.slice(-10)}*&select=name,phone,status,notes,total_purchase,last_contact_at&limit=1`
        );

        if (found?.[0]) {
          customerContext = found[0];
          console.log("Website chat customer found:", customerContext.name);
        }
      }
    }

    // کنترل سهمیه روزانه
    const limitCheck = await checkSiteLimit(websiteId, plan);

    if (limitCheck.exceeded) {
      return res.status(200).json({
        ok: false,
        reply: `⚠️ محدودیت پیام روزانه (${limitCheck.limit} پیام) پر شده. لطفاً فردا تلاش کنید.`,
      });
    }

    // ارسال درخواست از مسیر سرویس مرکزی هوش مصنوعی مشتری‌یار
    let result;

    try {
      result = await generateChatCompletion({
        systemPrompt: buildSystemPrompt(customerContext, businessName),
        messages: buildChatMessages(history, message),
        temperature: 0.8,
        maxOutputTokens: 1024,
        timeoutMs: 60000,
      });
    } catch (providerError) {
      console.error("Central AI provider error:", providerError);

      return res.status(200).json({
        ok: false,
        reply: "⚠️ در ارتباط با سرویس هوش مصنوعی خطایی رخ داد. لطفاً کمی بعد دوباره تلاش کنید.",
        error: providerError?.message || "AI_PROVIDER_ERROR",
      });
    }

    const reply = typeof result?.text === "string"
      ? result.text.trim()
      : "";

    if (!reply) {
      return res.status(200).json({
        ok: false,
        reply: "⚠️ پاسخ قابل استفاده‌ای از سرویس هوش مصنوعی دریافت نشد.",
      });
    }

    // ثبت مصرف فقط پس از دریافت پاسخ معتبر
    Promise.resolve(incrementSiteUsage(websiteId)).catch(error => {
      console.error("Website usage update failed:", error);
    });

    return res.status(200).json({
      ok: true,
      reply,
      model: result?.model || null,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Website chat server exception:", error);

    return res.status(500).json({
      ok: false,
      reply: "⚠️ خطای سرور.",
      error: error?.message || "SERVER_ERROR",
    });
  }
}
