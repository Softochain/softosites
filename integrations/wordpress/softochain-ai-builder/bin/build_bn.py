"""Builds languages/softochain-ai-builder-bn_BD.po/.mo from the .pot plus the dictionary below. Usage: python bin/build_bn.py"""
import re, struct, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
BN = {
 "AI Site Builder": "এআই সাইট বিল্ডার",
 "Build my site": "আমার সাইট বানান",
 "AI provider": "এআই প্রোভাইডার",
 "Connect AI agents": "এআই এজেন্ট কানেক্ট করুন",
 "Pro builders": "প্রো বিল্ডার",
 "Build my site with AI": "এআই দিয়ে আমার সাইট বানান",
 "Answer a few questions. The AI proposes a plan, you review and edit it, then the site is built with native Gutenberg blocks.": "কয়েকটি প্রশ্নের উত্তর দিন। এআই একটি পরিকল্পনা দেবে, আপনি দেখে এডিট করবেন, তারপর সাইট নেটিভ গুটেনবার্গ ব্লক দিয়ে তৈরি হবে।",
 "Business name": "ব্যবসার নাম",
 "Describe your business or idea": "আপনার ব্যবসা বা আইডিয়া লিখুন",
 "Category": "ক্যাটেগরি",
 "Site language": "সাইটের ভাষা",
 "English": "ইংরেজি",
 "Bangla (বাংলা)": "বাংলা",
 "Tone": "টোন",
 "Pages you want": "যে পেজগুলো চান",
 "One per line, e.g. Home, About, Services, Contact.": "প্রতি লাইনে একটি, যেমন হোম, আমাদের সম্পর্কে, সেবা, যোগাযোগ।",
 "Create my plan": "আমার পরিকল্পনা তৈরি করুন",
 "The AI is planning your site…": "এআই আপনার সাইটের পরিকল্পনা করছে…",
 "Review your site plan": "আপনার সাইটের পরিকল্পনা দেখুন",
 "Edit anything below. Nothing is created until you press Build.": "নিচে যেকোনো কিছু এডিট করুন। বিল্ড চাপার আগে কিছুই তৈরি হবে না।",
 "Site title": "সাইটের শিরোনাম",
 "Tagline": "ট্যাগলাইন",
 "Page": "পেজ",
 "sections": "সেকশন",
 "Colours": "রং",
 "Advanced: edit the plan as JSON": "অ্যাডভান্সড: পরিকল্পনা JSON আকারে এডিট করুন",
 "Apply JSON": "JSON প্রয়োগ করুন",
 "Building your pages…": "আপনার পেজগুলো তৈরি হচ্ছে…",
 "Back": "পেছনে",
 "Try again": "আবার চেষ্টা করুন",
 "Your site is ready": "আপনার সাইট তৈরি হয়ে গেছে",
 "View site": "সাইট দেখুন",
 "Edit home page": "হোম পেজ এডিট করুন",
 "Start over": "নতুন করে শুরু",
 "AI plans used today": "আজ ব্যবহৃত এআই পরিকল্পনা",
 "unlimited": "সীমাহীন",
 "Provider": "প্রোভাইডার",
 "Daily plan limit (0 = unlimited)": "দৈনিক পরিকল্পনার সীমা (০ = সীমাহীন)",
 "Save settings": "সেটিংস সংরক্ষণ করুন",
 "Settings saved.": "সেটিংস সংরক্ষিত হয়েছে।",
 "Test connection": "কানেকশন পরীক্ষা করুন",
 "Connection works.": "কানেকশন ঠিক আছে।",
 "Leave empty to keep it.": "রাখতে চাইলে ফাঁকা রাখুন।",
 "Remove stored key": "সংরক্ষিত কী মুছুন",
 "API key": "এপিআই কী",
 "Model": "মডেল",
 "Base URL": "বেজ ইউআরএল",
 "not configured": "কনফিগার করা নেই",
 "Connect your own AI agent": "আপনার নিজের এআই এজেন্ট কানেক্ট করুন",
 "Other page builders (Pro)": "অন্যান্য পেজ বিল্ডার (প্রো)",
 "The free plugin builds with Gutenberg only. Elementor, Bricks and Divi support is part of the paid Pro add-on.": "ফ্রি প্লাগইন শুধু গুটেনবার্গ দিয়ে বানায়। Elementor, Bricks ও Divi সাপোর্ট পেইড প্রো অ্যাড-অনে আছে।",
 "Pro": "প্রো",
 "Available": "উপলব্ধ",
 "Something went wrong": "কিছু একটা সমস্যা হয়েছে",
 "Network error. Check your connection and try again.": "নেটওয়ার্ক সমস্যা। ইন্টারনেট দেখে আবার চেষ্টা করুন।",
 "Notes": "নোট",
 "Copy": "কপি",
 "Copied": "কপি হয়েছে",
 "Start now": "এখনই শুরু করুন",
 "Daily AI generation limit reached (%d). It resets tomorrow, or raise the limit in AI Site Builder → Settings.": "দৈনিক এআই জেনারেশনের সীমা (%d) শেষ। আগামীকাল রিসেট হবে, অথবা এআই সাইট বিল্ডার → সেটিংসে সীমা বাড়ান।",
 "You are not allowed to do that.": "আপনার এই কাজ করার অনুমতি নেই।",
 "can build your whole site with Gutenberg in a few minutes.": "কয়েক মিনিটে গুটেনবার্গ দিয়ে আপনার পুরো সাইট বানিয়ে দিতে পারে।",
}
import sys; sys.path.insert(0,str(root/'bin'))
from bn_extra import EXTRA
BN.update(EXTRA)
pot = (root/'languages/softochain-ai-builder.pot').read_text(encoding='utf8')
head = '''msgid ""
msgstr ""
"Project-Id-Version: SoftoChain AI Builder 1.1.0\\n"
"Language: bn_BD\\n"
"MIME-Version: 1.0\\n"
"Content-Type: text/plain; charset=UTF-8\\n"
"Content-Transfer-Encoding: 8bit\\n"
"Plural-Forms: nplurals=2; plural=(n > 1);\\n"
'''
def unq(s): return s.encode().decode('unicode_escape').encode('latin1').decode('utf8') if False else bytes(s,'utf8').decode('unicode_escape').encode('latin-1','ignore').decode('utf8','ignore') if False else s.replace('\\"','"').replace('\\n','\n')
ids = re.findall(r'^msgid "(.*)"$', pot, re.M)
po = head; entries = {}
for i in ids:
    if not i: continue
    k = unq(i)
    if k in BN:
        po += '\nmsgid "%s"\nmsgstr "%s"\n' % (i, BN[k].replace('"','\\"'))
        entries[k] = BN[k]
(root/'languages/softochain-ai-builder-bn_BD.po').write_text(po, encoding='utf8')
# .mo
items = sorted(entries.items())
ids_b = b''; strs_b = b''; offs = []
for k, v in items:
    kb, vb = k.encode('utf8'), v.encode('utf8')
    offs.append((len(ids_b), len(kb), len(strs_b), len(vb)))
    ids_b += kb + b'\0'; strs_b += vb + b'\0'
n = len(items); ks = 7*4 + 16*n; vs = ks + len(ids_b)
koffs = b''; voffs = b''
for o1, l1, o2, l2 in offs:
    koffs += struct.pack('<II', l1, ks + o1); voffs += struct.pack('<II', l2, vs + o2)
mo = struct.pack('<IIIIIII', 0x950412de, 0, n, 28, 28 + 8*n, 0, 0) + koffs + voffs + ids_b + strs_b
(root/'languages/softochain-ai-builder-bn_BD.mo').write_bytes(mo)
print('translated', n, 'of', len([i for i in ids if i]))
