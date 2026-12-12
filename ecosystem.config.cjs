/**
 * PM2 Production Service Configuration for GO Gas Executive Suite.
 *
 * Splits the application into:
 *   1. go-gas-web             -> Compiled Express API + React Frontend (can be scaled)
 *   2. go-gas-whatsapp-worker -> Dedicated single-instance WhatsApp & Email Cron worker
 *
 * Usage:
 *   1. npm run build
 *   2. npx pm2 start ecosystem.config.cjs
 *   3. npx pm2 save
 */
module.exports = {
  apps: [
    {
      name: 'go-gas-web',
      script: './dist-server/server.mjs',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      kill_timeout: 8000,
      env: {
        NODE_ENV: 'production',
        PORT: 5050,
        WHATSAPP_MODE: 'worker-client',
        WHATSAPP_WORKER_URL: 'http://127.0.0.1:5051',
        CRON_ENABLED: 'false',
      },
      out_file: './logs/pm2-web-out.log',
      error_file: './logs/pm2-web-error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
    {
      name: 'go-gas-whatsapp-worker',
      script: './dist-server/whatsappWorker.mjs',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      kill_timeout: 10000,
      env: {
        NODE_ENV: 'production',
        WHATSAPP_MODE: 'worker',
        WHATSAPP_WORKER_URL: 'http://127.0.0.1:5051',
        CRON_ENABLED: 'true',
      },
      out_file: './logs/pm2-wa-out.log',
      error_file: './logs/pm2-wa-error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
  ],
};
