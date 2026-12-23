const fs=require('fs');let p=0,f=0;const c=(n,ok)=>{ok?p++:(f++,console.log('FAIL',n))};
const css=fs.readFileSync('public/css/style.css','utf8');
const block=css.slice(css.indexOf('fix/visual-fix'));
c('label one line',block.includes('.admin-profile-label{width:132px;white-space:nowrap}'));
c('field centred',block.includes('.admin-profile-field{align-items:center}'));
c('hero note aligned',block.includes('.admin-profile-hero-note{margin-left:100px}'));
c('profile form width',block.includes('.admin-profile-card .admin-form{max-width:720px}'));
c('shop inputs full width',block.includes('#settings-panel-shop input[type="text"]')&&block.includes('max-width:none'));
c('number stays narrow',css.includes('.settings-form input[type="number"]{max-width:190px}'));
c('mobile reset',block.includes('@media(max-width:768px)')&&block.includes('.admin-profile-hero-note{margin-left:0}'));
console.log(p+'/'+(p+f));process.exit(f?1:0)
