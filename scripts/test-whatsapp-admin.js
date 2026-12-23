const fs=require('fs');let pass=0,fail=0;const c=(n,ok)=>{ok?pass++:fail++;console.log((ok?'PASS ':'FAIL ')+n)};
const ejs=fs.readFileSync('views/admin/settings.ejs','utf8'),admin=fs.readFileSync('routes/admin.js','utf8'),save=fs.readFileSync('lib/settings-save.js','utf8'),chat=fs.readFileSync('chat-service/server.js','utf8'),foot=fs.readFileSync('views/partials/footer.ejs','utf8');
c('editable number+toggle in messages',ejs.includes('name="whatsapp_number"')&&ejs.includes('name="whatsapp_float_enabled"'));
c('keys owned by messages tab',save.includes("'whatsapp_number', 'whatsapp_float_enabled'"));
c('save normalized',admin.includes('formatBdPhoneIntl(req.body.whatsapp_number'));
c('invalid BD rejected',admin.includes('msgSettings.validateMessages')&&require('../lib/messages-settings').validateMessages({whatsapp_number:'123'},{card:'whatsapp'}));
c('push to chat sync',admin.includes('whatsappButtonEnabled:')&&chat.includes('patch.whatsappNumber'));
c('shop button uses setting',foot.includes('siteSettings.whatsapp_number'));
console.log(pass+'/'+(pass+fail));process.exit(fail?1:0);
