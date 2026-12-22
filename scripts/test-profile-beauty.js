const fs=require('fs');let p=0,f=0;const c=(n,ok)=>{ok?p++:(f++,console.log('FAIL',n))};
const e=fs.readFileSync('views/admin/profile.ejs','utf8'),css=fs.readFileSync('public/css/style.css','utf8');
c('current email shown',e.includes('Current email:'));
c('remove btn',e.includes('Remove photo'));
c('pw toggle',e.includes('profile-pw-toggle')&&e.includes('data-pw'));
c('labels for',e.includes('for="profile-display_name"')&&e.includes('id="profile-display_name"'));
c('short hints',!e.includes('256 × 256 px. The photo is saved'));
c('card css',css.includes('Profile beauty')&&css.includes('.admin-profile-card{border-radius:18px'));
c('mobile',css.includes('@media(max-width:768px){.admin-profile-card{padding:18px}'));
c('routes kept',e.includes('/admin/profile/details')&&e.includes('/admin/profile/two-factor/start'));
console.log(p+'/'+(p+f));process.exit(f?1:0)
