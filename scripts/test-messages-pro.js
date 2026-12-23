// fix/messages-pro — Messages tab audit + WhatsApp number clarity.
// Run: NODE_PATH=~/workspace/.tmp-chat-agents/node_modules node scripts/test-messages-pro.js
'use strict';
const fs=require('fs');const path=require('path');const util=require('util');
const ejs=require('ejs');const renderFile=util.promisify(ejs.renderFile);
const root=path.join(__dirname,'..');const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const css=read('public/css/style.css');const js=read('public/js/admin-settings-tabs.js');const admin=read('routes/admin.js');
let pass=0,fail=0;const check=(n,ok)=>{console.log((ok?'PASS ':'FAIL ')+n);ok?pass++:fail++;};
const base={siteName:'Goince',siteSettings:{},theme:'dark',csrfToken:'t',adminEmail:'a@b.c',adminRole:'Owner',adminPermissions:null,
adminNotifications:{pendingOrders:0,phoneQueue:0,unreadMessages:0,pendingReviews:0,openOrders:0,unreadChats:0,pendingReturns:0,total:0},
adminCurrentPath:'/admin/settings',searchQuery:'',activeTab:'messages',shopPhone:'+8801814697896',deliveryChargeInside:60,deliveryChargeOutside:120,
heroTitle:'',heroSubtitle:'',announcementText:'',shopAddress:'',facebookUrl:'',heroProductId:'',footerAbout:'',shopEmail:'',footerHours:'',
youtubeUrl:'',instagramUrl:'',paymentMode:'manual',gatewayProvider:'none',gatewayEnabled:'0',gatewayStoreId:'',gatewayMode:'sandbox',
gatewayPasswordSet:false,courierProvider:'none',courierEnabled:'0',courierMode:'sandbox',courierSteadfastKeySet:false,courierPathaoSecretSet:false,
courierPathaoPasswordSet:false,pathaoClientId:'',pathaoUsername:'',pathaoStoreId:'',whatsappPhoneNumberId:'',whatsappTokenSet:false,
whatsappTemplateName:'invoice_pdf',logoUrl:'/logo.png',faviconUrl:'/favicon.png',ogImageUrl:'/og.png',retention:{},products:[],message:null,pwMessage:null};
const panel=h=>{const a=h.indexOf('data-settings-panel="messages"');return h.slice(a,h.indexOf('data-settings-panel="system"',a));};
(async()=>{
let p=panel(await renderFile(path.join(root,'views/admin/settings.ejs'),base));
check('status summary pills',p.includes('Message Status')&&p.includes('Live Chat: On')&&p.includes('WhatsApp Button: On')&&p.includes('SMS: Not configured')&&p.includes('WhatsApp Invoice: Not configured'));
check('whatsapp number card: current = shop phone fallback',p.includes('WhatsApp Number — Change It Here')&&p.includes('+8801814697896 (shop phone number)'));
check('exact change place + link',p.includes('Settings → Live Chat &amp; WhatsApp')&&p.includes('https://expert.goince.com/admin/settings#live-chat-whatsapp')&&p.includes('ONE place'));
check('phone number ID is not number warning',p.includes('not</strong> your phone number')&&p.includes('Meta code — not your phone number'));
check('each card own save explained',p.includes('Each card below has its own Save button'));
check('secret pills not set', (p.match(/Not set yet/g)||[]).length>=3);
check('labels for/id',['chat-service-url','chat-login-email','sms-provider','sms-endpoint','whatsapp-phone-number-id'].every(id=>p.includes('for="'+id+'"')&&p.includes('id="'+id+'"')));
check('no sms-on warning when off',!p.includes('SMS is switched ON but not configured'));

p=panel(await renderFile(path.join(root,'views/admin/settings.ejs'),{...base,whatsappButtonNumber:'8801712345678',whatsappButtonEnabled:'0',liveChatEnabled:'0',
sms:{provider:'none',enabled:'1',apiKeySet:false,senderId:'',endpoint:'',orderStatusEnabled:'0'},whatsappPhoneNumberId:'123',whatsappTemplateName:''}));
check('saved number shown + button off + live chat off',p.includes('8801712345678')&&p.includes('WhatsApp Button: Off')&&p.includes('Live Chat: Off'));
check('sms on but not configured warns',p.includes('SMS is switched ON but not configured'));
check('whatsapp invoice incomplete warns',p.includes('WhatsApp invoice sending is incomplete'));

check('route loads whatsapp_number/enabled',admin.includes("'whatsapp_number', 'whatsapp_float_enabled'")&&admin.includes('whatsappButtonNumber'));
check('css pills dark+mobile',css.includes('.msg-pill.is-on')&&css.includes('[data-theme="dark"] .msg-pill')&&css.includes('.msg-wa-link{display:block'));
check('js live pill',js.includes('data-msg-pill'));
try{const {JSDOM}=require('jsdom');const html=await renderFile(path.join(root,'views/admin/settings.ejs'),base);
const dom=new JSDOM(html,{url:'https://goince.com/admin/settings#tab=messages',runScripts:'outside-only'});dom.window.eval(js);
const d=dom.window.document;const t=d.querySelector('[name="live_chat_enabled"]');t.checked=false;t.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
check('jsdom live chat pill updates',d.querySelector('[data-msg-pill="livechat"]').textContent==='Live Chat: Off');
}catch(e){check('jsdom ('+e.message+')',false);}
console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
})();
