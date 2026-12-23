const fs=require('fs');let p=0,f=0;const c=(n,ok)=>{ok?p++:(f++,console.log('FAIL',n))};
const css=fs.readFileSync('public/css/style.css','utf8');
const b=css.slice(css.indexOf('fix/visual-fix2'));
c('block exists',b.length>500);
c('profile head aligned',b.includes('max-width:1080px')&&b.includes('.admin-profile-page{margin:0 auto}'));
c('hero details flex',b.includes('.admin-profile-details{flex:1 1 260px}'));
c('pw toggle 44',b.includes('.profile-pw-toggle{min-height:44px!important}'));
c('dark hint contrast',b.includes('html[data-theme="dark"] .admin-profile-card .field-hint{color:#a8bdd6}'));
c('settings all tabs full width',b.includes('.settings-form input[type="text"]')&&b.includes('max-width:none'));
c('number narrow kept',css.includes('.settings-form input[type="number"]{max-width:190px}'));
c('table scrolls not clipped',b.includes('.settings-card .table-responsive{overflow-x:auto}'));
c('mobile buttons full',b.includes('@media(max-width:768px)')&&b.includes('.admin-profile-card .btn-danger'));
c('mobile 480 hero stack',b.includes('@media(max-width:480px)')&&b.includes('flex-direction:column;align-items:flex-start'));
c('codes one column mobile',b.includes('.two-factor-code-list{columns:1}'));
c('neon kept',css.includes('linear-gradient(135deg,#22d3ee,#a855f7)'));
console.log(p+'/'+(p+f));process.exit(f?1:0)
