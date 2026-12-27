# Jarvis والخصوصية

**التسجيل**
- Jarvis مبيسجلش صوت حد غير لما الشخص نفسه يدوس «موافق». اللي قال لأ أو مردّش، صوته بيترمي ومبيتحفظش.
- لما التسجيل يشتغل، اسمه بيبقى فيه `[REC]` وبينزل رسالة في شات الروم.
- بيتحفظ: ملف صوت لكل واحد وافق، اسمه، ورقم حسابه، وأوقات دخوله وخروجه. كمان أسماء ومعرّفات اللي كانوا في الروم وحالة موافقتهم.

**الأوامر الصوتية (لو متشغلة)**
- محتاجة موافقة منفصلة. الصوت مبيتحفظش خالص. ممكن يتسجل نص الأمر اللي اتقال لـ Jarvis بس.
- على السيرفر الصغير: السيرفر بيستنى كلمة «جارفيس» بس. بعد ما يسمعها، صوت الأمر ده لوحده (8 ثواني بالكتير، من نفس الشخص) بيتبعت لشركة Groq تحوله لكلام مكتوب. قبل كلمة «جارفيس» مفيش أي صوت بيتبعت، إلا لو الشخص نفسه اختار «always» (`/listen always:true`، وهي شغالة لصاحب السيرفر، وبتتقفل بـ `/listen always:false`): ساعتها كل جملة منه بتتبعت لـGroq يدور على الاسم فيها، ولو مش موجود بتترمي فورًا. ولمدة دقيقة بعد ما الشخص يقول الاسم، كل كلام نفس الشخص (هو بس) بيتبعت لـGroq من غير ما يقول الاسم تاني، حتى لو بيكلم صحابه، وممكن نصه يروح لموديل اللغة عشان يعرف الكلام ليه ولا لأ. لو قال الاسم تاني الدقيقة بتبدأ من الأول، ولو خرج من الروم أو سحب موافقته بتخلص فورًا. ولو Jarvis سأله سؤال، عنده 12 ثانية يرد من غير الاسم. ولما يدخل روم بيبدأ يسمع لوحده، بس للي وافق، و`[LISTEN]` بيبقى في اسمه. ممكن الكلمة تتسمع غلط، وساعتها الجملة دي هي اللي بتتبعت. اللي بيحصل عند Groq بيخضع لسياسة الخصوصية بتاعتهم.
- في ألعاب الروم (`/party`): طول ما فيه سؤال مفتوح (حوالي 20 ثانية بالكتير)، الجملة الجاية من كل واحد وافق على الأوامر الصوتية بتتبعت لـGroq من غير ما يقول «جارفيس». اللعبة بتقول ده في الشات أول ما تبدأ، و«stop the game» بتوقفها.
- `/memory`: بيحفظ بس اللي تطلب منه يفتكره عنك، وانت بس اللي تشوفه وتمسحه. باسوردات وأرقام كروت وبطاقات وتليفونات مرفوضة. وممكن يتبعت للموديل لما Jarvis يرد عليك.

**الرسايل والسيرفر**
- Jarvis بيقرا الرسايل عشان الحماية والألعاب والتيكتات.
- بيحفظ حاجات زي النقط والمستويات والتحذيرات. الرسايل اللي اتمسحت أو اتعدلت ممكن تنزل في روم للإدارة، ومحادثة التيكت ممكن تتحفظ للإدارة.
- لو صاحب السيرفر شغّل خدمة خارجية (زي الترجمة)، النص اللي بتطلب ترجمته بيتبعت للخدمة دي.

**صفحة الأغاني (لو متشغلة)**
- بتحفظ رقم حسابك، والسيرفر، وموافقتك على الشروط، والأغاني اللي حفظتها، وكوكي للدخول. بتستخدم YouTube، وتفاصيلها في صفحة الخصوصية جوه الموقع.

**فين ولمدة قد إيه**
- على سيرفر مأجر على الإنترنت بيديره صاحب السيرفر.
- التسجيلات بتتمسح من السيرفر بعد 14 يوم. صاحب السيرفر ممكن يكون نزّل نسخة على جهازه، ودي مش بتتمسح لوحدها.
- النسخ الاحتياطية لقاعدة البيانات بتفضل 14 نسخة ليلية.

**حقك**
- `/consent` تشوف أو تغيّر موافقتك في أي وقت.
- `/forgetme` يمسح البيانات اللي البوت حافظها عنك على السيرفر.
- النسخ اللي على جهاز صاحب السيرفر والنسخ الاحتياطية مش بيوصلها الأمر ده: ابعتله وهو يمسحها بإيده.
- استخدام التسجيل أو نشره بره الشلة محتاج موافقتك.

---

# Jarvis and your privacy

**Recording**
- Jarvis records your voice only after you press "Yes" yourself. If you say no or do not answer, your audio is dropped and never saved.
- While recording, its name shows `[REC]` and it posts a message in the voice channel chat.
- Saved: one audio file per person who agreed, names, account IDs and join/leave times, including who was in the room and their consent answer.

**Voice commands (if switched on)**
- Need their own consent. Audio is never saved. Only the text of a command addressed to Jarvis may be logged.
- On the small server: the server only waits for the word "Jarvis". After hearing it, the sound of that one command (at most 8 seconds, from that person) is sent to Groq to be turned into text. Nothing is sent before the word, unless that person chose "always" (`/listen always:true`; the owner has it on, `/listen always:false` turns it off): then each of their sentences is sent to Groq to look for the name, and dropped at once when it is not there. For one minute after a person says the name, everything that same person says (nobody else) is sent to Groq without the name, even talk with friends, and its text can go to the language model to decide whether it was meant for Jarvis. Saying the name again restarts the minute; leaving the room or withdrawing consent ends it at once. When Jarvis asks a question, that person has 12 seconds to answer without the name. When he joins a voice channel he starts listening by himself, but only to people who said yes, and `[LISTEN]` is in his name. The word can be heard by mistake, and then that sentence is sent. What Groq does with it is covered by Groq's own privacy policy.
- During a party game (`/party`) that somebody in the room started, answers need no "Jarvis": while a question is open (at most about 20 seconds), the next sentence of each person who allowed voice commands is sent to Groq too, two tries per person in most games. The game says so in the chat when it starts, and it ends with the question or with "stop the game".
- `/memory` keeps only what you ask Jarvis to remember about yourself. Only you can list or delete it, passwords and numbers of cards, IDs or phones are refused, and it is used when Jarvis answers you (so it can go to the language model then).

**Messages and server features**
- Jarvis reads messages for moderation, games and tickets.
- It stores things like points, levels and warnings. Deleted or edited messages may be posted in a staff channel, and ticket conversations may be kept for staff.
- If the owner turns on an outside service (such as translation), the text you ask to translate is sent to it.

**Music web page (if switched on)**
- Stores your account ID, the server, your acceptance of its terms, saved songs and a login cookie. It uses YouTube; details are on the page's own privacy page.

**Where and how long**
- On a rented internet server run by the server owner.
- Recordings are deleted from the server after 14 days. The owner may have downloaded a copy to their PC; that copy is not deleted automatically.
- Nightly database backups: the last 14 are kept.

**Your choices**
- `/consent`: see or change your answer at any time.
- `/forgetme`: deletes what the bot holds about you on the server.
- It cannot reach copies on the owner's PC or old backups: ask the owner and they delete them by hand.
- Using or publishing a recording outside the group needs your agreement.
