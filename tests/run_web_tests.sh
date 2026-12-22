#!/usr/bin/env bash
# 網頁端對端測試：建立暫時資料庫 → 載入 schema → 用瀏覽器操作網頁。
# 需要：PostgreSQL、Node.js；第一次請先在 tests/ 執行 npm install（並安裝 Playwright 的 Chromium）。
# 可用環境變數調整：PGHOST、PGPORT、PGUSER。
set -euo pipefail
cd "$(dirname "$0")"
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-postgres}"
DB="drawing_web_$$"
psql -d postgres -qc "create database $DB"
trap 'psql -d postgres -qc "drop database if exists $DB"' EXIT
psql -d "$DB" -q -v ON_ERROR_STOP=1 -f supabase_stub.sql \
  -f ../supabase/schema.sql -f ../supabase/002_require_active.sql -f ../supabase/003_grant_service_role.sql -f ../supabase/004_notification_outbox.sql -f ../supabase/005_dashboard.sql -f ../supabase/006_item_format.sql -f ../supabase/007_flow_improvements.sql -f ../supabase/008_admin_settings.sql -f ../supabase/009_search.sql -f ../supabase/010_dcc_claim.sql -f ../supabase/011_products.sql -f ../supabase/012_category_stats.sql -f ../supabase/013_login_codes.sql -f ../supabase/014_delete_user.sql -f ../supabase/015_client_errors.sql -f ../supabase/016_dcc_away.sql -f ../supabase/017_backup.sql -f ../supabase/018_backup_export_sheet.sql -f ../supabase/019_test_reports.sql -f ../supabase/020_material_note.sql -f ../supabase/021_test_report_library.sql -f ../supabase/022_test_report_latest.sql -f ../supabase/023_launch_fixes.sql -f ../supabase/024_product_fuzzy_search.sql -f ../supabase/025_dev_confirm.sql -f ../supabase/026_dev_storage.sql -f ../supabase/027_dev_dashboard_archive.sql -f ../supabase/028_dev_multi_items.sql -f ../supabase/029_dev_sales_remind.sql -f ../supabase/030_delivery_methods.sql -f ../supabase/031_rename_sales_dept.sql -f ../supabase/032_dev_request_flow.sql
node web/e2e.test.js "$DB"
node web/dev.test.js "$DB"
