# Project rules

## Performance
- Polling is only a safety net next to realtime: use intervals of 30s or more and skip ticks while `document.visibilityState === "hidden"`. Why: short polls from every open admin tab overloaded the database.
- Realtime handlers that trigger full reloads must be debounced (3–5s). Why: bursts of order/payment changes caused repeated full-history refetches.
- Heavy admin screens (Pedidos, Dashboard) keep a module-level cache and refresh in the background instead of showing a full-screen spinner. Why: instant navigation between admin tabs.
- Internal log tables (`cron.job_run_details`, `net._http_response`) are purged by `public.system_auto_maintenance()` every 6h via pg_cron, and on demand from Configurações → Saúde do Sistema (`admin_run_system_cleanup`). Why: their bloat (~635 MB) stalled the whole database.
