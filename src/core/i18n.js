// t(key, vars, locale). Modules add texts with `strings: { ar: {...}, en: {...} }`; ctx.t looks in the module first, then core.
export const CORE = {
  ar: {
    yes: 'موافق', no: 'لا', cancel: 'إلغاء', confirm: 'أيوه، نفّذ',
    not_allowed: 'الأمر ده مش متاح ليك.', busy: 'أنا مشغول في روم تانية دلوقتي.',
    error: 'حصلت مشكلة، جرّب تاني.', done: 'تمام.', cancelled: 'اتلغى.', timeout: 'الوقت خلص، ماعملتش حاجة.',
    not_yours: 'الزرار ده مش ليك.', expired: 'الزرار ده قديم.', confirm_q: 'متأكد؟ {text}',
    only_server: 'الأمر ده جوه السيرفر بس.', bad_args: 'ناقصني تفاصيل: {why}', unknown_action: 'مش عارف أعمل ده.', off_now: 'القسم ده مقفول دلوقتي.',
    consent_record_q: '🔴 **Jarvis بيسجل صوت المكالمة**، كل واحد في ملف لوحده. محدش بيتسجل غير اللي يدوس «موافق».',
    consent_listen_q: '🎙️ **Jarvis بيسمع الأوامر الصوتية.** مش هيسمع غير اللي يدوس «موافق»، والصوت مش بيتحفظ.',
    consent_foot: 'موافقتك بتتحفظ للمرات الجاية. تقدر تدوس «لا» في أي وقت، و /forgetme بيمسح كل حاجة عنك.',
    consent_yes_record: 'تمام، صوتك هيتسجل. تقدر توقف في أي وقت بـ«لا».', consent_yes_listen: 'تمام، هسمع أوامرك.',
    consent_no_record: 'تمام، صوتك مش هيتسجل.', consent_no_listen: 'تمام، مش هسمعك.',
    consent_state: 'تسجيل الصوت: {record} · الأوامر الصوتية: {listen}', on: 'شغال', off: 'مقفول', unset: 'لسه ماسألتكش',
    forget_q: 'ده هيمسح كل حاجة محفوظة عنك (موافقاتك، تسجيلاتك، وأي بيانات في باقي الأقسام). الاستثناء الوحيد: قرارات الإدارة السارية عليك، بتفضل لحد ما مدتها تخلص. مفيش رجوع.',
    forget_done: 'خلاص، مسحت بياناتك.', forget_partial: 'مسحت معظم الحاجات، بس دول فيهم مشكلة: {list}. قول للأدمن.',
    help_title: 'أوامر Jarvis', status_title: 'حالة Jarvis', uptime: 'شغال من {h} س {m} د · رام {mb} ميجا', voice_in: 'في روم: {name}',
  },
  en: {
    yes: 'Yes', no: 'No', cancel: 'Cancel', confirm: 'Yes, do it',
    not_allowed: 'You cannot use this.', busy: 'I am busy in another channel.',
    error: 'Something went wrong, try again.', done: 'Done.', cancelled: 'Cancelled.', timeout: 'Time is up, nothing was done.',
    not_yours: 'This button is not for you.', expired: 'This button is too old.', confirm_q: 'Are you sure? {text}',
    only_server: 'This works only inside the server.', bad_args: 'Something is missing: {why}', unknown_action: 'I do not know how to do that.', off_now: 'That part of me is off right now.',
    consent_record_q: '🔴 **Jarvis is recording this call**, one file per person. Only people who press "Yes" are recorded.',
    consent_listen_q: '🎙️ **Jarvis listens for voice commands.** Only people who press "Yes" are heard, and no audio is saved.',
    consent_foot: 'Your yes is remembered. Press "No" at any time; /forgetme deletes everything about you.',
    consent_yes_record: 'OK, your voice will be recorded. Press "No" to stop at any time.', consent_yes_listen: 'OK, I will hear your commands.',
    consent_no_record: 'OK, you will not be recorded.', consent_no_listen: 'OK, I will not listen to you.',
    consent_state: 'Recording: {record} · Voice commands: {listen}', on: 'on', off: 'off', unset: 'not asked yet',
    forget_q: 'This deletes everything saved about you (consents, recordings, and data in every module). The only exception: moderation cases about you that are still active stay until they expire. It cannot be undone.',
    forget_done: 'Done, your data is deleted.', forget_partial: 'Mostly deleted, but these had a problem: {list}. Tell the admin.',
    help_title: 'Jarvis commands', status_title: 'Jarvis status', uptime: 'up {h} h {m} min · RAM {mb} MB', voice_in: 'in channel: {name}',
  },
};

export function createI18n(defaultLang = 'ar') {
  const packs = { core: CORE };
  const lang = (l) => (String(l ?? '').startsWith('en') ? 'en' : String(l ?? '').startsWith('ar') ? 'ar' : defaultLang);
  const find = (scope, key, l) => packs[scope]?.[l]?.[key] ?? packs[scope]?.[l === 'ar' ? 'en' : 'ar']?.[key];
  const t = (scope) => (key, vars = {}, locale) => {
    const l = lang(locale);
    const text = find(scope, key, l) ?? find('core', key, l) ?? key;
    return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  };
  return { add: (scope, pack) => { packs[scope] = pack; }, for: t, both: (scope) => (key, vars) => `${t(scope)(key, vars, 'ar')}\n${t(scope)(key, vars, 'en')}`, lang };
}
