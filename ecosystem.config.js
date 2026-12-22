// PM2 config — live server-e `pm2 start ecosystem.config.js` diye chalao.
// Server restart / reboot holeo PM2 nije theke abar chalu korbe (`pm2 startup` ekbar run korte hobe).
module.exports = {
  apps: [{
    name: 'goince',
    script: 'server.js',
    instances: 1,
    exec_mode: 'fork',
    // Thread cuts (fix/process-fix3): libuv pool threads and
    // V8 background threads count toward the host process
    // limit. Measured per worker: pool 2 = 9 threads,
    // pool 1 = 8, pool 1 + --v8-pool-size=1 = 6. server.js
    // defaults UV_THREADPOOL_SIZE=1 itself; the V8 flag can
    // only be set before Node starts, i.e. here (PM2) or as
    // NODE_OPTIONS in the cPanel Node app environment.
    env: {
      NODE_ENV: 'production', PORT: 3000,
      UV_THREADPOOL_SIZE: '1',
      NODE_OPTIONS: '--v8-pool-size=1',
    },
    max_restarts: 10,
    error_file: './logs/err.log',
    out_file: './logs/out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss'
  }]
};
