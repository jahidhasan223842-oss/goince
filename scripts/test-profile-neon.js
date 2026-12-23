const fs=require('fs');let p=0,f=0;const c=(n,ok)=>{ok?p++:(f++,console.log('FAIL',n))};
const css=fs.readFileSync('public/css/style.css','utf8');
const _n=css.indexOf('Profile Midnight Neon');const _v=css.indexOf('fix/visual-fix');const block=css.slice(_n,_v>_n?_v:undefined);
c('neon block',block.length>0);
c('deep navy dark',block.includes('#0b1226')&&block.includes('#111c3a'));
c('cyan violet gradient',block.includes('linear-gradient(135deg,#22d3ee,#a855f7)'));
c('dark scoped',block.includes('html[data-theme="dark"] .admin-profile-card'));
c('light accents',block.includes('.admin-profile-hero{box-shadow'));
c('avatar gradient',block.includes('.admin-profile-hero .admin-profile-avatar{background:linear-gradient'));
c('nav active neon',block.includes('.admin-profile-nav a.is-active{background:linear-gradient'));
c('primary gradient',block.includes('.admin-profile-card .btn-primary{background:linear-gradient'));
c('no layout change',!/(width|height|padding|margin|display|grid|flex|position|font-size|max-width)\s*:/.test(block));
c('beauty layout kept',css.includes('.admin-profile-card{border-radius:18px;padding:24px'));
console.log(p+'/'+(p+f));process.exit(f?1:0)
