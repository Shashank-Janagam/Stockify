-- Provision once as the schema administrator. Set the login password separately.
BEGIN;
CREATE ROLE aegis_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE aegis_reader SET default_transaction_read_only = on;
ALTER ROLE aegis_reader SET statement_timeout = '2s';
CREATE SCHEMA analytics;
REVOKE ALL ON SCHEMA analytics FROM PUBLIC;
CREATE VIEW analytics.trades WITH (security_barrier=true) AS
 SELECT s.symbol,t.side,t.quantity,t.price,t.realized_pnl,t.created_at
 FROM public.trades t JOIN public.users u ON u.id=t.user_id
 JOIN public.stocks s ON s.id=t.stock_id WHERE u.uid=current_setting('aegis.uid',true);
CREATE VIEW analytics.orders WITH (security_barrier=true) AS
 SELECT s.symbol,o.side,o.quantity,o.price,o.order_type,o.updated_at
 FROM public.orders o JOIN public.users u ON u.id=o.user_id
 JOIN public.stocks s ON s.id=o.stock_id WHERE u.uid=current_setting('aegis.uid',true);
CREATE VIEW analytics.positions WITH (security_barrier=true) AS
 SELECT s.symbol,p.remaining_quantity,p.entry_price,p.status,p.updated_at
 FROM public.positions p JOIN public.users u ON u.id=p.user_id
 JOIN public.stocks s ON s.id=p.stock_id WHERE u.uid=current_setting('aegis.uid',true);
CREATE VIEW analytics.wallet_transactions WITH (security_barrier=true) AS
 SELECT w.transaction_type,w.reference_type,w.amount,w.balance_after,w.created_at
 FROM public.wallet_transactions w JOIN public.users u ON u.id=w.user_id
 WHERE u.uid=current_setting('aegis.uid',true);
CREATE VIEW analytics.wallet_accounts WITH (security_barrier=true) AS
 SELECT w.available_balance FROM public.wallet_accounts w JOIN public.users u ON u.id=w.user_id
 WHERE u.uid=current_setting('aegis.uid',true) AND (w.account_type='LIVE' OR w.account_type IS NULL);
GRANT USAGE ON SCHEMA analytics TO aegis_reader;
GRANT SELECT ON analytics.trades,analytics.positions,analytics.orders,
 analytics.wallet_transactions,analytics.wallet_accounts TO aegis_reader;
COMMIT;
