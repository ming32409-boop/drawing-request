#!/usr/bin/env bash
# 在本機 PostgreSQL 建立暫時資料庫，執行 schema.sql 並跑權限與流程測試。
# 需要：psql、python3，以及可連線的 PostgreSQL（預設 localhost:5432、使用者 postgres）。
# 可用環境變數調整：PGHOST、PGPORT、PGUSER。
set -euo pipefail
cd "$(dirname "$0")"
HOST="${PGHOST:-localhost}"; PORT="${PGPORT:-5432}"; export PGUSER="${PGUSER:-postgres}"
DB="drawing_test_$$"
psql -h "$HOST" -p "$PORT" -d postgres -qc "create database $DB"
trap 'psql -h "$HOST" -p "$PORT" -d postgres -qc "drop database if exists $DB"' EXIT
psql -h "$HOST" -p "$PORT" -d "$DB" -q -v ON_ERROR_STOP=1 -f supabase_stub.sql -f ../supabase/schema.sql -f ../supabase/002_require_active.sql -f ../supabase/003_grant_service_role.sql -f ../supabase/004_notification_outbox.sql -f ../supabase/005_dashboard.sql -f ../supabase/006_item_format.sql -f ../supabase/007_flow_improvements.sql -f ../supabase/008_admin_settings.sql -f ../supabase/009_search.sql -f ../supabase/010_dcc_claim.sql -f ../supabase/011_products.sql -f ../supabase/012_category_stats.sql -f ../supabase/013_login_codes.sql -f ../supabase/014_delete_user.sql -f ../supabase/015_client_errors.sql -f ../supabase/016_dcc_away.sql -f ../supabase/017_backup.sql -f ../supabase/018_backup_export_sheet.sql -f ../supabase/019_test_reports.sql -f ../supabase/020_material_note.sql -f ../supabase/021_test_report_library.sql -f ../supabase/022_test_report_latest.sql -f ../supabase/023_launch_fixes.sql -f ../supabase/024_product_fuzzy_search.sql -f ../supabase/025_dev_confirm.sql -f ../supabase/026_dev_storage.sql -f ../supabase/027_dev_dashboard_archive.sql -f ../supabase/028_dev_multi_items.sql -f ../supabase/029_dev_sales_remind.sql -f ../supabase/030_delivery_methods.sql -f ../supabase/031_rename_sales_dept.sql -f ../supabase/032_dev_request_flow.sql
python3 test_schema.py "$HOST" "$PORT" "$DB"
python3 test_dev_confirm.py "$HOST" "$PORT" "$DB"
