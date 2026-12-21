import { createClient } from '@supabase/supabase-js';

/*
 * Moshtriyar Brand Studio — Generative Vector Logo Engine
 * General-purpose Persian/English business logo generator.
 * Four distinct SVG art directions; no external image service required.
 * Keeps the existing Supabase authentication and subscription rules.
 */

const C = {
  gold:'#C49A35', red:'#C62838', blue:'#2563EB', green:'#087F5B',
  purple:'#7542C8', ink:'#172033', white:'#FFFFFF', silver:'#94A3B8',
  orange:'#EA580C', pink:'#DB2777', navy:'#142B50', brown:'#784421',
  teal:'#0891B2', cream:'#F7F4EC', charcoal:'#111827', lime:'#84A31B'
};
const PALETTES = {
  automotive:['#172033','#C49A35','#D7DEE8'], retail:['#142B50','#EA580C','#FFFFFF'],
  jewelry:['#171717','#C49A35','#F3E7C2'], beauty:['#7B315A','#D9A6B8','#F8EAF0'],
  food:['#49301F','#C47A32','#F4E7CE'], fashion:['#171717','#B89A68','#E8E4DC'],
  technology:['#102A43','#16A6B6','#8BD3DD'], property:['#142B50','#C49A35','#E0E6ED'],
  medical:['#087F70','#2C91C8','#E7F5F2'], education:['#243B70','#D2A84A','#E8EDF8'],
  fitness:['#20242E','#E34B4B','#D7DEE8'], legal:['#172A45','#B89A55','#E7E1D2'],
  construction:['#303B4A','#E18A27','#D9DEE4'], architecture:['#252B36','#B49A72','#E8E5DF'],
  agriculture:['#315B3A','#A5A84A','#F0EBD7'], nature:['#285B48','#9ABF85','#E8F1E6'],
  travel:['#174B72','#E6A64B','#DCEAF1'], logistics:['#183B5B','#E68A32','#DDE5EC'],
  finance:['#183A54','#B99A50','#E5E9ED'], cleaning:['#168A9B','#BDE6E8','#F2FAFA'],
  photography:['#252B36','#B99A50','#E8E8E8'], agriculture_service:['#42633D','#D1A94D','#F4EEDC'],
  general:['#233B68','#C49A35','#E8EDF5']
};
const COLOR_WORDS = [
  [/طلایی|طلا|gold|golden/i,'#C49A35'],[/قرمز|سرخ|red/i,'#C62838'],
  [/مشکی|سیاه|black/i,'#172033'],[/سفید|white/i,'#FFFFFF'],[/آبی|blue/i,'#2563EB'],
  [/سبز|green/i,'#087F5B'],[/بنفش|purple/i,'#7542C8'],[/نقره|silver/i,'#94A3B8'],
  [/نارنجی|orange/i,'#EA580C'],[/صورتی|pink/i,'#DB2777'],[/سرمه|navy/i,'#142B50'],
  [/قهوه.?ای|brown/i,'#784421'],[/فیروزه|turquoise|teal/i,'#0891B2']
];

function norm(v='') {
  return String(v).toLowerCase().normalize('NFKC')
    .replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[ـ\u200c\u200f]/g,' ')
    .replace(/[\s_-]+/g,' ').trim();
}
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
}
function categoryOf(value) {
  const t = norm(value);
  const rules = [
    ['automotive',/اتو گالری|اتومبیل|خودرو|ماشین|نمایشگاه ماشین|نمایشگاه خودرو|car dealer|automotive|auto gallery|mechanic|تعمیرگاه|کارواش|قطعات خودرو|لوازم یدکی/],
    ['jewelry',/طلا|جواهر|زرگر|زیور|سکه|بدلیجات|ساعت فروشی|gold|jewel|jewelry/],
    ['beauty',/زیبایی|آرایش|سالن|ناخن|پوست|میکاپ|مژه|اسپا|beauty|salon|cosmetic/],
    ['food',/کافه|قهوه|رستوران|غذا|فست فود|فستفود|نانوایی|شیرینی|قنادی|آشپزی|coffee|cafe|restaurant|food|bakery/],
    ['fashion',/لباس|پوشاک|بوتیک|مد|مزون|کیف|کفش|fashion|clothing|apparel|boutique/],
    ['technology',/فناوری|نرم افزار|هوش مصنوعی|دیجیتال|کامپیوتر|موبایل|برنامه نویسی|تکنولوژی|tech|software|digital|ai|computer/],
    ['property',/املاک|مسکن|مشاور املاک|ملک|property|real estate/],
    ['architecture',/معماری|معمار|طراحی داخلی|دکوراسیون|interior|architect/],
    ['construction',/ساختمان|عمران|پیمانکار|تاسیسات|جوشکاری|سنگ کاری|کابینت|ساخت و ساز|construction|engineering/],
    ['medical',/پزشک|دندان|درمان|کلینیک|آزمایشگاه|دارو|سلامت|پرستاری|فیزیوتراپی|medical|dental|clinic|health/],
    ['education',/مدرسه|آموزش|دانشگاه|کتاب|موسسه آموزشی|کلاس|زبان|education|school|academy|learning/],
    ['fitness',/ورزش|باشگاه|بدنسازی|فیتنس|یوگا|رزمی|fitness|gym|sport|yoga/],
    ['legal',/حقوق|وکیل|وکالت|دادگاه|مشاور حقوقی|legal|law|attorney/],
    ['agriculture',/کشاورزی|باغ|گلخانه|دامداری|مرغداری|زراعت|بذر|کود|agriculture|farm/],
    ['nature',/گل فروشی|گلخانه|گیاه|طبیعت|محیط زیست|فضای سبز|گل و گیاه|flower|plant|garden|eco/],
    ['travel',/گردشگری|مسافرت|آژانس هواپیمایی|هتل|اقامتگاه|تور|سفر|travel|tourism|hotel|journey/],
    ['logistics',/حمل و نقل|باربری|پست|ارسال|لجستیک|پیک|ترابری|logistics|shipping|delivery|freight/],
    ['finance',/حسابداری|مالی|سرمایه|بیمه|بانک|صرافی|مشاوره مالی|finance|accounting|insurance/],
    ['cleaning',/نظافت|خدماتی|قالیشویی|خشکشویی|شستشو|cleaning|laundry/],
    ['photography',/عکاسی|آتلیه|فیلمبرداری|تصویربرداری|photography|studio|video/],
    ['retail',/فروشگاه|فروش آنلاین|آنلاین شاپ|آنلاین|بازرگانی|تجارت|پخش|سوپرمارکت|خرده فروشی|فروش|store|shop|retail|e commerce|market/]
  ];
  for (const [key,re] of rules) if (re.test(t)) return key;
  return 'general';
}
function paletteFor(text, category) {
  const found=[];
  for (const [re,color] of COLOR_WORDS) { const m=re.exec(String(text)); if(m) found.push({i:m.index,c:color}); }
  for (const m of String(text).matchAll(/#[0-9a-f]{6}\b/gi)) found.push({i:m.index,c:m[0]});
  found.sort((a,b)=>a.i-b.i);
  const out=[];
  for(const x of found) if(!out.includes(x.c)) out.push(x.c);
  for(const c of (PALETTES[category]||PALETTES.general)) if(out.length<3&&!out.includes(c)) out.push(c);
  return out.slice(0,3);
}
function hash(s) { let h=2166136261; for(const ch of norm(s)){h^=ch.codePointAt(0);h=Math.imul(h,16777619);} return h>>>0; }
function symbol(category,p,s,a,seed) {
  const stroke=`fill="none" stroke="${p}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"`;
  const symbols={
    automotive:`<path d="M-104 25l20-48q5-13 20-17l32-9h64l32 9q15 4 20 17l20 48v34h-208z" fill="${p}"/><path d="M-65-30q65-31 130 0l15 35H-80z" fill="${s}"/><circle cx="-62" cy="56" r="13" fill="${a}"/><circle cx="62" cy="56" r="13" fill="${a}"/><path d="M-86 22h172" stroke="${a}" stroke-width="5"/>`,
    jewelry:`<path d="M-92-25l43-59h98l43 59L0 91z" fill="none" stroke="${p}" stroke-width="10"/><path d="M-92-25H92M-49-84L-25-25 0 91 25-25 49-84" fill="none" stroke="${s}" stroke-width="6"/><path d="M0-111l9 18 19 9-19 9L0-57-9-75l-19-9 19-9z" fill="${a}"/>`,
    beauty:`<path d="M0 91C-96 26-79-48-25-48-14-82-4-96 0-103 4-96 14-82 25-48 79-48 96 26 0 91z" fill="${p}"/><path d="M0 78Q-36 4 0-72Q36 4 0 78z" fill="${s}"/><path d="M0-52v108" stroke="${a}" stroke-width="5"/>`,
    food:`<path d="M0-99C-21-57-72-28-72 25a72 72 0 00144 0C72-28 21-57 0-99z" fill="${p}"/><path d="M-39 20Q0-28 39 20 0 76-39 20z" fill="${s}"/><path d="M0-5q-15 25 0 49" stroke="${a}" stroke-width="7" fill="none"/>`,
    fashion:`<path d="M-69-63l40-27q29 43 58 0l40 27 31 66-40 20-18-30v98h-84v-98l-18 30-40-20z" fill="${p}"/><path d="M-29-90Q0-24 29-90" fill="none" stroke="${s}" stroke-width="8"/>`,
    technology:`<path d="M0-99l86 50v98L0 99l-86-50v-98z" ${stroke}/><circle cx="-35" cy="-19" r="13" fill="${s}"/><circle cx="35" cy="-19" r="13" fill="${a}"/><circle cy="43" r="13" fill="${p}"/><path d="M-22-19h44M-28-7l21 38M28-7L7 31" ${stroke}/>` ,
    property:`<path d="M-102-4L0-91 102-4M-76-27v112h152V-27" ${stroke}/><path d="M-18 85V18h36v67" fill="${s}"/><rect x="-54" y="5" width="24" height="25" fill="${a}"/><rect x="30" y="5" width="24" height="25" fill="${a}"/>`,
    architecture:`<path d="M-94 78V-63h188V78zM-62 45V-29h124v74M-94-63l94-42 94 42" ${stroke}/><path d="M-62 45h124M0-29v74" stroke="${s}" stroke-width="6"/>`,
    construction:`<path d="M-92 82V-10l46-35 46 35v92M0 82V-54l46-35 46 35V82" ${stroke}/><path d="M-72 8h52M20-10h52" stroke="${a}" stroke-width="8"/>`,
    medical:`<path d="M-27-91h54v64h64v54H27v64h-54V27h-64v-54h64z" fill="${p}"/><path d="M-68 2h34l16-24 20 51 19-35 14 8h31" fill="none" stroke="${s}" stroke-width="7"/>`,
    education:`<path d="M-104-28L0-78 104-28 0 22z" fill="${p}"/><path d="M-65 0v49q65 43 130 0V0" fill="none" stroke="${s}" stroke-width="10"/><path d="M104-28v75" stroke="${a}" stroke-width="7"/>`,
    fitness:`<path d="M-99-39v78M-70-59v118M-44 0h88M70-59v118M99-39v78" stroke="${p}" stroke-width="17" stroke-linecap="round"/><path d="M-44 0h88" stroke="${a}" stroke-width="9"/>`,
    legal:`<path d="M0-99v177M-83-54h166M-83-54l-27 70h54zM83-54L56 16h54zM-48 78h96M-64 96h128" ${stroke}/><circle cy="-99" r="10" fill="${a}"/>`,
    agriculture:`<path d="M0 91C-14 30-68 10-70-51-12-52 5-20 0 18 6-35 34-78 79-81 83-20 43 29 0 41" fill="none" stroke="${p}" stroke-width="11" stroke-linecap="round"/><path d="M0 90V-30" stroke="${s}" stroke-width="8"/>`,
    nature:`<path d="M0 91C-89 40-80-61 57-91 83 16 43 70 0 91z" fill="${p}"/><path d="M0 82Q5 2 51-57M0 52L-42 5M0 25L36-11" fill="none" stroke="${s}" stroke-width="7"/>`,
    travel:`<path d="M-98 10L98-65 38 91 7 35z" fill="${p}"/><path d="M7 35L98-65" stroke="${s}" stroke-width="8"/><circle cx="-55" cy="-57" r="13" fill="${a}"/>`,
    logistics:`<path d="M-96-62h125v115H-96zM29-25h43l34 39v39H29z" ${stroke}/><circle cx="-55" cy="58" r="17" fill="${s}"/><circle cx="70" cy="58" r="17" fill="${a}"/>`,
    finance:`<path d="M-99-35L0-91 99-35zM-82-18v91M-28-18v91M28-18v91M82-18v91M-102 84h204" ${stroke}/><path d="M-55 42l36-30 28 15 48-47" fill="none" stroke="${a}" stroke-width="8"/>`,
    cleaning:`<path d="M-10-96h20l12 47-8 22 51 91H-65l51-91-8-22z" fill="${p}"/><path d="M-42 28h84M-25 48h50" stroke="${s}" stroke-width="7"/><path d="M70-70l8-17 8 17 17 8-17 8-8 17-8-17-17-8z" fill="${a}"/>`,
    photography:`<path d="M-99-55h53l15-22h62l15 22h53v137H-99z" ${stroke}/><circle r="43" fill="none" stroke="${s}" stroke-width="10"/><circle r="16" fill="${a}"/>`,
    retail:`<path d="M-83-45h166l18 127H-101z" fill="${p}"/><path d="M-55-45q0-55 55-55t55 55" fill="none" stroke="${s}" stroke-width="11"/><path d="M-48 2h96M-48 28h63" stroke="${a}" stroke-width="8"/>`,
    general:`<path d="M0-105l27 78 78 27-78 27L0 105l-27-78-78-27 78-27z" fill="${p}"/><circle r="31" fill="${s}"/><circle r="11" fill="${a}"/>`
  };
  return symbols[category] || symbols.general;
}
function frame(shape,color) {
  if(shape==='abstract') return '';
  if(shape==='square') return `<rect x="-126" y="-126" width="252" height="252" rx="28" fill="none" stroke="${color}" stroke-width="4"/>`;
  if(shape==='rectangle') return `<rect x="-151" y="-111" width="302" height="222" rx="24" fill="none" stroke="${color}" stroke-width="4"/>`;
  return `<circle r="126" fill="none" stroke="${color}" stroke-width="4"/>`;
}
function txt(value,y,size,color,weight=700,extra='') {
  return `<text x="384" y="${y}" text-anchor="middle" direction="rtl" unicode-bidi="plaintext" font-family="Vazirmatn,Tahoma,Arial,sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}" ${extra}>${esc(value)}</text>`;
}
function initials(name) {
  const parts=norm(name).split(' ').filter(Boolean);
  return (parts.length>1?parts.slice(0,2).map(x=>[...x][0]).join(''):[...String(name).trim()].slice(0,2).join('')) || 'M';
}
function createLogo(name,type,shape,palette,variant) {
  const [p,s,a]=palette; const cat=categoryOf(`${type} ${name}`);
  const mark=symbol(cat,p,s,a,hash(name+type));
  const n=[...name].length, titleSize=n>28?30:n>21?37:n>15?44:56;
  const subSize=[...type].length>30?16:20;
  const dark=variant===3;
  const bg=[ '#FFFFFF','#F8F6F0','#F3F6FA','#111827' ][variant];
  let art='';
  if(variant===0) {
    // Signature emblem: framed symbol, deliberate hierarchy and divider.
    art=`<g transform="translate(384 254)">${frame(shape,p)}${mark}</g><path d="M270 421H498" stroke="${a}" stroke-width="4" stroke-linecap="round"/>${txt(name,505,titleSize,s,850)}${txt(type,554,subSize,p,550)}<circle cx="384" cy="421" r="5" fill="${p}"/>`;
  } else if(variant===1) {
    // Premium seal: concentric engraving and compact central insignia.
    art=`<circle cx="384" cy="278" r="177" fill="none" stroke="${p}" stroke-width="3"/><circle cx="384" cy="278" r="165" fill="none" stroke="${a}" stroke-width="1.5" stroke-dasharray="3 7"/><g transform="translate(384 245) scale(.76)">${mark}</g>${txt(name,405,Math.min(titleSize,39),s,850)}<path d="M286 434H482" stroke="${p}" stroke-width="2"/>${txt(type,475,18,p,600)}<path d="M384 83l8 15-8 15-8-15z" fill="${a}"/>`;
  } else if(variant===2) {
    // Contemporary abstract monogram: custom deterministic initials + symbol geometry.
    const mono=esc(initials(name)); const angle=hash(name)%24-12;
    art=`<g transform="translate(384 258) rotate(${angle})"><path d="M0-142L123-71V71L0 142-123 71V-71z" fill="none" stroke="${p}" stroke-width="5"/><path d="M0-116L101-58V58L0 116-101 58V-58z" fill="${a}" opacity=".12"/><text x="0" y="34" text-anchor="middle" font-family="Vazirmatn,Tahoma,Arial,sans-serif" font-size="112" font-weight="900" fill="${p}">${mono}</text><circle cx="105" cy="-105" r="12" fill="${a}"/></g><path d="M330 438H438" stroke="${a}" stroke-width="5" stroke-linecap="round"/>${txt(name,522,Math.min(titleSize,52),s,850)}${txt(type,570,subSize,p,550)}`;
  } else {
    // Editorial wordmark: dark luxury canvas, horizontal rules and small brand symbol.
    art=`<g transform="translate(384 211) scale(.48)">${mark}</g><path d="M224 314H544" stroke="${p}" stroke-width="2"/><path d="M366 314H402" stroke="${a}" stroke-width="6" stroke-linecap="round"/>${txt(name,421,n>25?35:n>17?47:61,'#FFFFFF',900)}<path d="M270 463H498" stroke="${p}" stroke-width="2"/>${txt(type,520,subSize+2,a,650)}<text x="384" y="603" text-anchor="middle" font-family="Arial,sans-serif" font-size="13" letter-spacing="5" fill="#9CA3AF">MOSHTRIYAR BRAND STUDIO</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 768 768" role="img" aria-label="${esc(name)} logo"><rect width="768" height="768" fill="${bg}"/>${art}</svg>`;
}

export default async function handler(req,res) {
  if(req.method!=='POST') { res.setHeader('Allow','POST'); return res.status(405).json({success:false,error:'Method not allowed'}); }
  try {
    const authorization=req.headers.authorization||'';
    if(!authorization.startsWith('Bearer ')) return res.status(401).json({success:false,error:'لطفاً وارد حساب شوید.'});
    if(!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({success:false,error:'تنظیمات سرور ناقص است.'});
    const supabase=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY);
    const {data:{user},error:authError}=await supabase.auth.getUser(authorization.slice(7).trim());
    if(authError||!user) return res.status(401).json({success:false,error:'نشست نامعتبر است.'});
    const {data:profile,error:profileError}=await supabase.from('profiles').select('plan,logo_count,subscription_end_date').eq('id',user.id).single();
    if(profileError||!profile) return res.status(404).json({success:false,error:'پروفایل یافت نشد.'});
    const isAdmin=Boolean(process.env.ADMIN_USER_ID)&&user.id===process.env.ADMIN_USER_ID;
    const plan=profile.plan||'free', count=Number(profile.logo_count||0);
    const active=Boolean(profile.subscription_end_date)&&new Date(profile.subscription_end_date).getTime()>Date.now();
    if(!isAdmin) {
      if(!active||!['pro','business','vip_yearly'].includes(plan)) return res.status(403).json({success:false,error:'اشتراک معتبر برای ساخت لوگو لازم است.'});
      if(plan==='pro'&&count>=5) return res.status(403).json({success:false,error:'سهمیه ساخت لوگوی شما تمام شده است.'});
    }
    const {businessName,businessType,shape='circle',color='blue'}=req.body||{};
    if(typeof businessName!=='string'||typeof businessType!=='string'||!businessName.trim()||!businessType.trim()||businessName.trim().length>60||businessType.trim().length>60) return res.status(400).json({success:false,error:'نام و نوع کسب‌وکار معتبر وارد کنید.'});
    const name=businessName.trim(), type=businessType.trim();
    const safeShape=['circle','square','rectangle','abstract'].includes(shape)?shape:'circle';
    const category=categoryOf(`${type} ${name}`), palette=paletteFor(color,category);
    const logos=Array.from({length:4},(_,i)=>createLogo(name,type,safeShape,palette,i));
    if(!isAdmin&&plan==='pro') {
      const {data:updated,error:updateError}=await supabase.from('profiles').update({logo_count:count+1}).eq('id',user.id).eq('logo_count',count).lt('logo_count',5).select('logo_count');
      if(updateError||!updated?.length) return res.status(409).json({success:false,error:'ثبت سهمیه ناموفق بود. دوباره تلاش کنید.'});
    }
    return res.status(200).json({success:true,logos,count:logos.length});
  } catch(error) {
    console.error('Logo generation error:',error?.message||error);
    return res.status(500).json({success:false,error:'خطا در ساخت لوگو. دوباره تلاش کنید.'});
  }
}
